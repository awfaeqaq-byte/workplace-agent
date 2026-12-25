"""Install pinned optional browser assets on WSL, local to the project only.

Run via wsl -d Ubuntu --exec python3 -I scripts/setup-workspace.py.
No system installation, image pulls, home directory or host browser profiles.
"""
import argparse, hashlib, os, subprocess, shutil, zipfile
from pathlib import Path

root = Path(__file__).resolve().parents[1] / '.local' / 'p0'
sources = {
    'main/b/bubblewrap/bubblewrap_0.9.0-1build1_amd64.deb':'dde30d1f24da50446d647ed504ec8dc5a714f171974d054c70a589b48ba38b48',
    'universe/f/fonts-wqy-zenhei/fonts-wqy-zenhei_0.9.45-8_all.deb':'496969d65dc5664a3291e678d5cbef6815dc308ee5bf37b656c00af2cb490410',
    'main/n/nspr/libnspr4_4.35-1.1build1_amd64.deb':'e579e72d091f6c7a13f5a756c31065b15aae5b81840d61b069355aa2283c07b4',
    'main/a/alsa-lib/libasound2t64_1.2.11-1build2_amd64.deb':'c2f0caa30869876791ba349bef4907d5cfec47b8cfd1ae9889a05dce0feb7c39',
    'main/n/nss/libnss3_3.98-1build1_amd64.deb':'88247fe0db5cd4c273b7dd026d9ded4ff9ba828b62437d12a2f1c2abc29468d2',
    'chrome.zip':'5a72bbd73f9031eaca95a604d8e0c2a88286bf35109f2036928ca28c0152a430',
}
chrome_url='https://storage.googleapis.com/chrome-for-testing-public/161.0.8219.4/linux64/chrome-headless-shell-linux64.zip'
def digest(path):
    with path.open('rb') as f: return hashlib.file_digest(f,'sha256').hexdigest()
def get(name,sha,online):
    f=root/'downloads'/Path(name).name
    if f.is_file() and digest(f)==sha: return f
    if online:
        urls=[chrome_url] if name=='chrome.zip' else [
            'https://'+host+'/ubuntu/pool/'+name for host in ('archive.ubuntu.com','mirrors.aliyun.com','mirrors.tuna.tsinghua.edu.cn')]
        partial=f.with_suffix('.part')
        for url in urls:
            result=subprocess.run(['/usr/bin/curl','-fLsS','--proto','=https','--retry','2','--max-time','600',url,'-o',str(partial)])
            if not result.returncode and digest(partial)==sha:
                partial.replace(f)
                return f
    raise SystemExit('Missing or unverified component: '+f.name)
if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--download',action='store_true',help='Fetch missing pinned public components')
    options=parser.parse_args()
    target=root/'runtime'
    (root/'downloads').mkdir(parents=True, exist_ok=True)
    archives=[get(n,h,options.download) for n,h in sources.items()]
    target.mkdir(parents=True,exist_ok=True)
    for f in archives:
        print('Verified',f.name,flush=True)
        if f.suffix=='.zip':
            with zipfile.ZipFile(f) as z:z.extractall(target)
        else:
            subprocess.run(['/usr/bin/dpkg-deb','--extract',str(f),str(target)],check=True)
    chrome=target/'chrome-headless-shell-linux64'/'chrome-headless-shell'
    chrome.chmod(0o755)
    env={'LD_LIBRARY_PATH':str(target/'usr/lib/x86_64-linux-gnu'),'PATH':'/usr/bin:/bin'}
    check=subprocess.check_output(['/usr/bin/ldd',str(chrome)],env=env,text=True)
    missing=[s for s in check.splitlines() if 'not found' in s]
    if missing: raise SystemExit('Required Ubuntu libraries unavailable: '+' '.join(missing))
    (target/'ready').write_text(digest(chrome))
    print('Browser installed locally at',target)
