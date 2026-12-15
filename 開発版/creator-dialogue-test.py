import csv
import importlib.util
import json
import shutil
import struct
import subprocess
import tempfile
import unittest
import wave
from pathlib import Path

spec = importlib.util.spec_from_file_location('dialogue', Path(__file__).with_name('creator-dialogue.py'))
d = importlib.util.module_from_spec(spec)
spec.loader.exec_module(d)


class Tests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)

    def wav(self, name, rate, frames, level):
        p = self.root / name
        with wave.open(str(p), 'wb') as w:
            w.setparams((1, 2, rate, frames, 'NONE', 'not compressed'))
            w.writeframes(struct.pack('<h', level) * frames)
        return p

    def test_script_formats(self):
        p = self.root / '台本.txt'
        p.write_text('霊夢「こんにちは」\n魔理沙「一緒に制作しよう」\n', encoding='utf-8')
        rows = [['霊夢', 'こんにちは'], ['魔理沙', '一緒に制作しよう']]
        self.assertEqual(d.read_script(p), rows)
        p = self.root / '台本.tsv'
        p.write_text('霊夢\tこんにちは\n魔理沙\t一緒に制作しよう\n', encoding='utf-8')
        self.assertEqual(d.read_script(p), rows)
        p.write_text('霊夢\t余分\t列\n', encoding='utf-8')
        with self.assertRaises(ValueError):
            d.read_script(p)

    @unittest.skipUnless(shutil.which('ffmpeg') and shutil.which('ffprobe'), 'local FFmpeg/FFprobe required')
    def test_actual_cross_tool_export_and_pcm(self):
        script = self.root / '台本.csv'
        rows = [['解説者', '文,「引用」'], ['聞き手', '二行\nのセリフ <重要>'], ['解説者', '終わり']]
        with script.open('w', encoding='utf-8-sig', newline='') as f:
            csv.writer(f).writerows(rows)
        clips = [self.wav('一.wav', 8000, 2000, 1200), self.wav('二.wav', 16000, 8000, -500), self.wav('三.wav', 48000, 6000, 800)]
        before = [d.digest(p) for p in [script, *clips]]
        out = self.root / '編集用'
        result = d.build_project(script, clips, out, sample_rate=48000, gap_ms=125, preview=True)
        self.assertEqual([r['startMs'] for r in result['lines']], [0, 375, 1000])
        self.assertEqual([r['endMs'] for r in result['lines']], [250, 875, 1125])
        self.assertEqual(result['totalFrames'], 54000)
        self.assertEqual(d.read_script(out / 'script.csv'), rows)
        self.assertIn('00:00:00,375 --> 00:00:00,875', (out / 'subtitles.srt').read_text(encoding='utf-8'))
        self.assertIn('二行 のセリフ &lt;重要&gt;', (out / 'subtitles.vtt').read_text(encoding='utf-8'))
        for name, sha in result['files'].items():
            self.assertEqual(d.digest(out / name), sha)
        with wave.open(str(out / 'narration.wav'), 'rb') as w:
            data = w.readframes(w.getnframes())
            self.assertEqual(w.getnframes(), 54000)
        self.assertEqual(data[12000*2:18000*2], bytes(6000*2))
        info = json.loads(subprocess.check_output(['ffprobe','-v','error','-show_streams','-of','json',str(out/'preview.mkv')]))
        self.assertEqual([s['codec_type'] for s in info['streams']], ['audio','subtitle'])
        extracted = subprocess.check_output(['ffmpeg','-v','error','-i',str(out/'preview.mkv'),'-map','0:s:0','-f','srt','-']).decode('utf-8')
        self.assertIn('00:00:00,375 --> 00:00:00,875', extracted)
        self.assertIn('解説者：文,「引用」', extracted)
        self.assertEqual([d.digest(p) for p in [script, *clips]], before)
        with self.assertRaises(ValueError):
            d.build_project(script, clips, out)

    @unittest.skipUnless(shutil.which('ffmpeg'), 'local FFmpeg required')
    def test_invalid_input_never_publishes(self):
        script = self.root / 'script.csv'
        script.write_text('A,first\nB,second\n', encoding='utf-8')
        clip = self.wav('good.wav', 8000, 1000, 1)
        bad = self.root / 'bad.wav'
        bad.write_bytes(b'not audio')
        out = self.root / 'out'
        with self.assertRaises(RuntimeError):
            d.build_project(script, [clip, bad], out)
        self.assertFalse(out.exists())
        self.assertFalse(list(self.root.glob('.myai2-dialogue-*')))
        with self.assertRaises(ValueError):
            d.build_project(script, [clip], out)


if __name__ == '__main__':
    unittest.main()
