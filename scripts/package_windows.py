"""Build the Windows edition from an explicit allowlist, offline production tree and Vite output.
Use Python 3.11+ in the project root. No sessions, operator keys or model weights enter this file.
"""
from pathlib import Path
import argparse
import hashlib
import os
import shutil
import sys
from zipfile import ZipFile, ZIP_DEFLATED

root = Path(__file__).resolve().parent.parent
parser = argparse.ArgumentParser()
parser.add_argument('--stage',type=Path,default=root/'.local/staging/Nexus')
parser.add_argument('--node',type=Path,default=Path(shutil.which('node') or 'node.exe'))
parser.add_argument('--dist',type=Path,default=root/'.local/ready')
parser.add_argument('--out',type=Path,default=root/'release/Nexus-v0.15-rc1-Windows-x64.zip')
parser.add_argument('--extract',type=Path,help='an empty target for local verification')
parser.add_argument('--reuse',type=Path,help='previous locally verified Windows zip with the same production lock')
args=parser.parse_args()
if sys.platform!='win32': sys.exit('Use a Windows x64 installation of the pinned dependencies.')
if not args.node.is_file() or args.node.suffix.lower()!='.exe': sys.exit('Select the Windows Node.js 24.24.0 executable.')
def sha(path):
    with path.open('rb') as f: return hashlib.file_digest(f,'sha256').hexdigest()
if sha(args.node)!='c817b866ab733d09e1a996acda3ce713fb6aa57cb950a276f94da5836998bd62':
    sys.exit('This build uses the signed Windows x64 Node.js 24.24.0 binary. Verify before changing the pin.')
if (args.stage/'package-lock.json').read_bytes()!=(root/'package-lock.json').read_bytes(): sys.exit('Stale npm production tree.')
if not (args.dist/'index.html').is_file(): sys.exit('Build the UI first.')
sources={}
def add(source, target):
    name=Path(target).as_posix()
    if any(part in {'.local','.git','__pycache__','.cache','pgdata','.env'} for part in Path(name).parts):raise ValueError(name)
    if source.is_symlink() or not source.is_file():raise ValueError(source)
    if name.endswith(('.gguf','.log','.pyc','.pfx','.key','.pem','.bak')) or name in {'connection.json','service.json'}:raise ValueError(name)
    if name.casefold() in sources:raise ValueError('duplicate path '+name)
    sources[name.casefold()]=(source,'Nexus/'+name)
def include(folder, alias):
    for f in folder.rglob('*'):
        if not f.is_file():continue
        n=f.relative_to(folder)
        if alias=='node_modules':
            # Front-end libraries are bundled in dist. Keep their package metadata and license.
            if n.parts[0] in {'react','react-dom','lucide-react','scheduler'} and not (n.name.lower().startswith(('license','copyright','notice')) or n.name=='package.json'):continue
            if n.name.endswith(('.map','.d.ts','.d.mts','.d.cts')) or n.parts[0]=='.bin':continue
            if n.name=='.package-lock.json':continue
        add(f,Path(alias)/n)
for folder in ['docs','public','scripts','server','shared','src','test']:
    include(root/folder,folder)
include(args.dist,'dist')
if args.reuse:
    if not args.reuse.is_file() or sha(args.reuse)!=args.reuse.with_suffix('.zip.sha256').read_text('ascii').split()[0]:
        sys.exit('Runtime cache integrity check failed.')
    with ZipFile(args.reuse) as old:
        if old.read('Nexus/package-lock.json')!=(root/'package-lock.json').read_bytes():
            sys.exit('Different dependency tree.')
        for n in old.namelist():
            if not n.startswith('Nexus/node_modules/'):continue
            if '..' in Path(n).parts or '\\' in n or ':' in n:raise ValueError(n)
            sources[n[6:].casefold()]=(None,n)
else:
    include(args.stage/'node_modules','node_modules')
add(args.node,'.runtime/node.exe')
add(root/'docs/licenses/Node-LICENSE.txt','.runtime/LICENSE.txt')
for name in ['package.json','package-lock.json','README.md','index.html','tsconfig.json','vite.config.ts','启动 Nexus.cmd','停止 Nexus.cmd','启动模型复核版.cmd','启动管家对话.cmd','启动管家电脑.cmd','先读我.txt']:
    add(root/name,name)
for f in root.glob('*.mjs'):add(f,f.name)
# The main API imports the workspace routes even when no WSL session is in
# use. Check the production tree *and* reused ZIPs before creating any archive.
required=[
    'node_modules/fastify/fastify.js','node_modules/@embedded-postgres/windows-x64/native/bin/pg_ctl.exe',
    'node_modules/playwright/package.json','node_modules/playwright/index.mjs',
    'node_modules/playwright-core/package.json','node_modules/playwright-core/browsers.json',
    'node_modules/playwright-core/index.mjs','node_modules/playwright-core/index.js',
    'node_modules/playwright-core/lib/bootstrap.js','node_modules/playwright-core/lib/coreBundle.js',
    'node_modules/ipaddr.js/package.json','node_modules/ipaddr.js/lib/ipaddr.js',
    'node_modules/@modelcontextprotocol/sdk/package.json','node_modules/quickjs-emscripten/package.json',
    'server/kernel/quick-worker.mjs','server/team/store.ts','server/kernel/store.ts','server/live/store.ts',
    'dist/index.html','server/main.ts','server/agent/sandbox.ts','server/agent/linux/launch.py',
    'server/agent/linux/browser.py','server/agent/linux/files.py','scripts/setup-workspace.py',
]
missing=[key for key in required if key.casefold() not in sources]
if missing:
    sys.exit('Missing required files. Check the production dependencies and rebuild the staging tree.\n'+'\n'.join(missing))
out=args.out
out.parent.mkdir(parents=True,exist_ok=True)
tmp=out.with_suffix('.pending.zip')
with ZipFile(tmp,'w',compression=ZIP_DEFLATED,compresslevel=5) as z:
    if args.reuse:
        with ZipFile(args.reuse) as old:
            for f,name in sources.values():
                if f is None:z.writestr(name,old.read(name))
    for _,(f,name) in sorted(sources.items()):
        if f is not None:z.write(f,name)
with ZipFile(tmp) as z:
    fault=z.testzip()
    if fault:sys.exit('CRC failure '+fault)
    print('ZIP entries',len(z.namelist()),'longest path',max(map(len,z.namelist())))
    if args.extract:
        args.extract.mkdir(parents=True,exist_ok=True)
        if any(args.extract.iterdir()): sys.exit('Choose an empty extraction directory.')
        z.extractall(args.extract)
        for f,name in sources.values():
            unpacked=args.extract/name
            if z.getinfo(name).file_size!=unpacked.stat().st_size: sys.exit('Size mismatch '+name)
tmp.replace(out)
digest=sha(out)
out.with_suffix('.zip.sha256').write_text(digest+'  '+out.name+'\n',encoding='ascii')
print(out,out.stat().st_size,'bytes')
print(digest)
