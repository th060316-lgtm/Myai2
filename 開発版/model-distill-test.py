"""Synthetic optimizer/encoder test only: no real LLM or external data."""
import importlib.util
from pathlib import Path
from types import SimpleNamespace
import unittest
import torch
from torch import nn

spec = importlib.util.spec_from_file_location('distill', Path(__file__).with_name('model-distill.py'))
d = importlib.util.module_from_spec(spec)
spec.loader.exec_module(d)

class Tokenizer:
    def apply_chat_template(self, messages, tokenize, add_generation_prompt):
        prefix = [1, 2, 3]
        return prefix if add_generation_prompt else prefix + [4, 5]

class Student(nn.Module):
    def __init__(self):
        super().__init__()
        self.base = nn.Embedding(8, 4)
        self.base.weight.requires_grad_(False)
        self.a = nn.Linear(4, 2, bias=False)
        self.b = nn.Linear(2, 8, bias=False)
    def forward(self, input_ids, labels):
        z = self.b(self.a(self.base(input_ids)))
        loss = nn.functional.cross_entropy(z[:, :-1].reshape(-1, 8), labels[:, 1:].reshape(-1), ignore_index=-100)
        return SimpleNamespace(loss=loss)

class Tests(unittest.TestCase):
    def test_mask_and_limit(self):
        row = {'prompt':'問い', 'response':'答え'}
        self.assertEqual(d.encode(Tokenizer(), row, 5), ([1,2,3,4,5], [-100,-100,-100,4,5]))
        with self.assertRaises(ValueError): d.encode(Tokenizer(), row, 4)
        class Broken(Tokenizer):
            def apply_chat_template(self, messages, tokenize, add_generation_prompt):
                return [1,2] if add_generation_prompt else [1,3,4]
        with self.assertRaises(ValueError): d.encode(Broken(), row, 10)
    def test_split(self):
        with self.assertRaises(ValueError): d.check_split([{'prompt':'Ａ  B'}],[{'prompt':'a b'}])
        d.check_split([{'prompt':'日本語'}],[{'prompt':'別課題'}])
    def test_real_gradient_and_frozen_base(self):
        torch.set_num_threads(1)
        torch.manual_seed(19)
        model = Student()
        base = model.base.weight.detach().clone()
        weights = model.a.weight.detach().clone()
        train = [([1,3,4,5], [-100,-100,4,5])]
        held = [([2,3,4,5], [-100,-100,4,5])]
        result = d.fit(model, train, held, 'cpu', 40, 0.05, 19)
        self.assertLess(result['heldoutLossAfter'], result['heldoutLossBefore'])
        self.assertTrue(torch.equal(base, model.base.weight))
        self.assertFalse(torch.equal(weights, model.a.weight))
        self.assertEqual(result['optimizerSteps'], 40)
        self.assertEqual(result['capability'], 'NOT_TESTED')
        print('SYNTHETIC heldout loss', result['heldoutLossBefore'], '->', result['heldoutLossAfter'])
    def test_no_trainable_parameters(self):
        model = Student()
        for p in model.parameters(): p.requires_grad_(False)
        with self.assertRaises(ValueError): d.fit(model, [], [], 'cpu', 1, .1, 42)

if __name__ == '__main__': unittest.main()
