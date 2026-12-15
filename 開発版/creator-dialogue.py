"""Transfer a creator's speaker/dialogue script to an editable, local audio/subtitle project."""
import argparse
import csv
import hashlib
import json
import re
import shutil
import subprocess
import tempfile
import wave
from pathlib import Path


def digest(file):
    h = hashlib.sha256()
    with Path(file).open('rb') as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b''):
            h.update(chunk)
    return h.hexdigest()


def read_script(file, *, format=None, encoding='utf-8-sig'):
    file = Path(file)
    kind = (format or file.suffix.lstrip('.')).lower()
    with file.open(encoding=encoding, newline='') as f:
        if kind in ('csv', 'tsv'):
            rows = list(csv.reader(f, delimiter=',' if kind == 'csv' else '\t', strict=True))
        elif kind == 'txt':
            rows = []
            for line in f:
                if not line.strip():
                    continue
                match = re.fullmatch(r'([^「\r\n]+)「(.+)」', line.rstrip('\r\n'))
                if not match:
                    raise ValueError('Invalid speaker「dialogue」 line')
                rows.append(list(match.groups()))
        else:
            raise ValueError('Select CSV, TSV or TXT explicitly')
    rows = [row for row in rows if row]
    if not rows or any(len(row) != 2 or not all(x.strip() and '\x00' not in x for x in row) for row in rows):
        raise ValueError('Expected nonempty speaker/dialogue pairs without a header')
    return rows


def clock(ms, sep):
    seconds, milli = divmod(ms, 1000)
    minutes, sec = divmod(seconds, 60)
    hour, minute = divmod(minutes, 60)
    return f'{hour:02d}:{minute:02d}:{sec:02d}{sep}{milli:03d}'


def caption(speaker, dialogue):
    # Keep original text in the script and timeline; fold line breaks for subtitle transport.
    text = ' '.join((speaker + '：' + dialogue).splitlines())
    return text.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')


def write_subtitles(dest, timeline, sep, vtt=False):
    with dest.open('x', encoding='utf-8', newline='\n') as f:
        if vtt:
            f.write('WEBVTT\n\n')
        for row in timeline:
            if not vtt:
                f.write(str(row['id']) + '\n')
            f.write(clock(row['startMs'], sep) + ' --> ' + clock(row['endMs'], sep) + '\n')
            f.write(caption(row['speaker'], row['dialogue']) + '\n\n')


def execute(exe, args, timeout):
    proc = subprocess.run([exe, *args], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                          stderr=subprocess.PIPE, timeout=timeout, check=False)
    if proc.returncode:
        raise RuntimeError('FFmpeg failed: ' + proc.stderr.decode('utf-8', errors='replace')[-1200:])


def build_project(script, clips, output, *, format=None, encoding='utf-8-sig', ffmpeg=None,
                  sample_rate=48000, channels=1, gap_ms=120, timeout=180, preview=False):
    """No downloads or environment changes. The caller selects local sources and a new output directory."""
    script = Path(script).resolve(strict=True)
    paths = [Path(p).resolve(strict=True) for p in clips]
    rows = read_script(script, format=format, encoding=encoding)
    out = Path(output).resolve()
    if len(paths) != len(rows) or any(not p.is_file() for p in paths):
        raise ValueError('Provide one existing audio clip per dialogue, in script order')
    if out.exists() or not out.parent.is_dir():
        raise ValueError('Output must be a new directory under an existing parent')
    if type(sample_rate) is not int or sample_rate < 1000 or channels not in (1, 2) or type(gap_ms) is not int or gap_ms < 0 or timeout <= 0:
        raise ValueError('Invalid audio settings')
    exe = shutil.which(str(ffmpeg or 'ffmpeg'))
    if not exe:
        raise RuntimeError('Existing FFmpeg executable not found; provide its path')
    inputs = [{'path': str(p), 'sha256': digest(p)} for p in [script, *paths]]
    # Publish only after complete output and source recheck. Never modify source media.
    with tempfile.TemporaryDirectory(prefix='.myai2-dialogue-', dir=out.parent) as tmp:
        stage = Path(tmp) / 'project'
        stage.mkdir()
        audio = stage / 'clips'
        audio.mkdir()
        timeline = []
        cursor = 0
        gap = round(gap_ms * sample_rate / 1000)
        expected_pcm = hashlib.sha256()
        with wave.open(str(stage / 'narration.wav'), 'wb') as joined:
            joined.setparams((channels, 2, sample_rate, 0, 'NONE', 'not compressed'))
            for index, ((speaker, dialogue), source) in enumerate(zip(rows, paths), 1):
                clip = audio / f'{index:06d}.wav'
                execute(exe, ['-nostdin', '-v', 'error', '-n', '-protocol_whitelist', 'file,pipe',
                              '-i', str(source), '-map', '0:a:0', '-vn', '-sn', '-dn',
                              '-ar', str(sample_rate), '-ac', str(channels), '-c:a', 'pcm_s16le', str(clip)], timeout)
                with wave.open(str(clip), 'rb') as w:
                    frames = w.getnframes()
                    if frames <= 0 or (w.getframerate(), w.getnchannels(), w.getsampwidth()) != (sample_rate, channels, 2):
                        raise RuntimeError('Decoded audio format or length mismatch')
                    end = cursor + frames
                    start_ms, end_ms = round(cursor * 1000 / sample_rate), round(end * 1000 / sample_rate)
                    if end_ms <= start_ms:
                        raise ValueError('Audio clip too short for subtitle resolution')
                    timeline.append({'id': index, 'speaker': speaker, 'dialogue': dialogue,
                                     'clip': clip.relative_to(stage).as_posix(), 'sourceSha256': inputs[index]['sha256'],
                                     'startFrame': cursor, 'endFrame': end, 'startMs': start_ms, 'endMs': end_ms})
                    while data := w.readframes(65536):
                        joined.writeframesraw(data)
                        expected_pcm.update(data)
                    cursor = end
                if index != len(rows):
                    remaining = gap
                    while remaining:
                        count = min(65536, remaining)
                        data = bytes(count * channels * 2)
                        joined.writeframesraw(data)
                        expected_pcm.update(data)
                        remaining -= count
                    cursor += gap
        with wave.open(str(stage / 'narration.wav'), 'rb') as check:
            h = hashlib.sha256()
            while data := check.readframes(65536):
                h.update(data)
            if check.getnframes() != cursor or h.digest() != expected_pcm.digest():
                raise RuntimeError('Joined PCM verification failed')
        with (stage / 'script.csv').open('x', encoding='utf-8-sig', newline='') as f:
            csv.writer(f).writerows(rows)
        if read_script(stage / 'script.csv') != rows:
            raise RuntimeError('Script round-trip failed')
        write_subtitles(stage / 'subtitles.srt', timeline, ',')
        write_subtitles(stage / 'subtitles.vtt', timeline, '.', vtt=True)
        if preview:
            execute(exe, ['-nostdin', '-v', 'error', '-n', '-i', str(stage / 'narration.wav'),
                          '-i', str(stage / 'subtitles.srt'), '-map', '0:a:0', '-map', '1:0',
                          '-c:a', 'copy', '-c:s', 'srt', str(stage / 'preview.mkv')], timeout)
        if any(digest(p) != record['sha256'] for p, record in zip([script, *paths], inputs)):
            raise RuntimeError('Source changed during production')
        project = {'schema': 'myai2.creator-dialogue.v1', 'sampleRate': sample_rate, 'channels': channels,
                   'gapFrames': gap, 'totalFrames': cursor, 'lines': timeline,
                   'inputs': inputs, 'pcmSha256': expected_pcm.hexdigest(),
                   'files': {p.relative_to(stage).as_posix(): digest(p) for p in sorted(stage.rglob('*')) if p.is_file()}}
        (stage / 'timeline.json').write_text(json.dumps(project, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        if out.exists():
            raise FileExistsError('Output created by another process')
        stage.rename(out)
    return project


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('script')
    p.add_argument('output')
    p.add_argument('--clips', nargs='+', required=True)
    p.add_argument('--format', choices=['csv', 'tsv', 'txt'])
    p.add_argument('--encoding', default='utf-8-sig')
    p.add_argument('--ffmpeg')
    p.add_argument('--sample-rate', type=int, default=48000)
    p.add_argument('--channels', type=int, default=1)
    p.add_argument('--gap-ms', type=int, default=120)
    p.add_argument('--timeout', type=float, default=180)
    p.add_argument('--preview', action='store_true')
    args = vars(p.parse_args())
    print(json.dumps(build_project(**args), ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
