"""Count a single public projection offline. Never load provider code or log input."""
import hashlib
import sys
from pathlib import Path

root = Path(__file__).resolve().parents[2] / '.local' / 'v012-tokens'
sys.path.insert(0, str(root))
from tokenizers import Tokenizer

vocab = (root / 'tokenizer.json').read_bytes()
if hashlib.sha256(vocab).hexdigest() != '89085f12ef79460ac5f66d1119325ddfc694b4ab209d80bbd81d35f081dc9614':
    raise ValueError('Unexpected vocabulary')
tokenizer = Tokenizer.from_buffer(vocab)
if tokenizer.truncation or tokenizer.padding:
    raise ValueError('Unexpected tokenizer settings')
text = sys.stdin.buffer.read().decode('utf8')
print(sum(len(tokenizer.encode(text[i:i + 65536], add_special_tokens=False))
          for i in range(0, len(text), 65536)))
