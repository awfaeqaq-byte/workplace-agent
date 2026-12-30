"""Prepare only the private offline vocabulary and tokenizer extension for the Nexus agency runtime."""
from pathlib import Path
import hashlib
import io
import subprocess
import sys
import urllib.request
import zipfile

DEST = Path(__file__).resolve().parent.parent / '.local' / 'v012-tokens'
VOCAB = DEST / 'tokenizer.json'
URL = 'https://cdn.deepseek.com/api-docs/deepseek_v4_tokenizer.zip'
SHA256 = '89085f12ef79460ac5f66d1119325ddfc694b4ab209d80bbd81d35f081dc9614'
DEST.mkdir(parents=True,exist_ok=True)

if not VOCAB.exists():
    with urllib.request.urlopen(URL,timeout=60) as r:
        payload=r.read(24*1024**2)
    with zipfile.ZipFile(io.BytesIO(payload)) as zip_file:
        entry=zip_file.getinfo('deepseek_v4_tokenizer/tokenizer.json')
        if entry.file_size > 16*1024**2:
            raise SystemExit('Unexpected vocabulary size.')
        model=zip_file.read(entry)
    if hashlib.sha256(model).hexdigest()!=SHA256:
        raise SystemExit('The published tokenizer has changed. Check the new vocabulary before using it.')
    with VOCAB.open('xb') as f:
        f.write(model)
if hashlib.sha256(VOCAB.read_bytes()).hexdigest()!=SHA256:
    raise SystemExit('Unexpected local vocabulary. No files replaced.')
if not (DEST / 'tokenizers').is_dir():
    subprocess.run([sys.executable,'-I','-B','-m','pip','--isolated','install','--index-url','https://pypi.org/simple',
        '--only-binary=:all:','--disable-pip-version-check','--no-cache-dir','--no-compile','--no-deps',
        '--target',str(DEST),'tokenizers==0.22.2'],check=True)

sys.path.insert(0,str(DEST))
import tokenizers

model=tokenizers.Tokenizer.from_file(str(VOCAB))
if tokenizers.__version__!='0.22.2' or model.truncation or model.padding or not len(model.encode('测试')):
    raise SystemExit('Tokenizer verification failed.')
print('DeepSeek V4 offline tokenizer ready.')
