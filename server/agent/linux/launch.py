"""Rootless, networkless workspaces for the Windows demo. Fails closed."""
import hashlib, os, resource, sys
from pathlib import Path

here = Path(__file__).resolve().parent
assets = here.parents[2] / '.local' / 'p0' / 'runtime'
bwrap = assets / 'usr/bin/bwrap'
if os.getuid() != 65534 or sys.argv[1:] not in (['browser'], ['files']):
    raise SystemExit('Expected unprivileged account and workspace kind')
if not (assets/'ready').is_file() or hashlib.sha256(bwrap.read_bytes()).hexdigest() != '3e33f8255e1411ada346db27028c25ef5ba4fa3327754a2321ea4c8732a3bc10':
    raise SystemExit('Run scripts/setup-workspace.py first')
os.umask(0o077)
resource.setrlimit(resource.RLIMIT_CORE,(0,0))
resource.setrlimit(resource.RLIMIT_NOFILE,(1024,1024))
resource.setrlimit(resource.RLIMIT_NPROC,(512,512))
resource.setrlimit(resource.RLIMIT_FSIZE,(80*1024**2,80*1024**2))
args = [str(bwrap),'--unshare-all','--unshare-user','--new-session','--die-with-parent',
        '--disable-userns','--uid','65534','--gid','65534','--cap-drop','ALL','--clearenv',
        '--setenv','HOME','/tmp/home','--setenv','PATH','/usr/bin','--setenv','LANG','C.UTF-8',
        '--setenv','TZ','UTC','--hostname','nexus','--proc','/proc','--dev','/dev',
        '--size',str(192*1024**2),'--tmpfs','/tmp','--dir','/tmp/home',
        '--size',str(64*1024**2),'--tmpfs','/dev/shm',
        '--symlink','usr/bin','/bin','--symlink','usr/lib','/lib','--symlink','usr/lib64','/lib64']
def bind(src,dest=None):
    args.extend(['--ro-bind',str(src),dest or str(src)])

for path in ('/usr/lib/x86_64-linux-gnu','/usr/lib64','/usr/lib/python3.12','/usr/bin/python3.12','/usr/lib/locale'):
    bind(path)
if sys.argv[1]=='browser':
    args.remove('--disable-userns')
    bind(assets/'chrome-headless-shell-linux64','/chrome')
    bind(assets/'usr/lib/x86_64-linux-gnu','/deps')
    bind(assets/'usr/share/fonts/truetype/wqy','/usr/share/fonts/truetype/wqy')
    for path in ('/etc/fonts','/usr/share/fontconfig','/usr/share/fonts/truetype/dejavu'):
        bind(path)
    args+=['--setenv','LD_LIBRARY_PATH','/deps','--chdir','/tmp']
else:
    for program in 'ls cat pwd wc head tail grep sort uniq date echo du sha256sum cut'.split():
        bind('/usr/bin/'+program)
    args+=['--size',str(48*1024**2),'--tmpfs','/work','--chdir','/work']
bind(here/(sys.argv[1]+'.py'),'/entry.py')
args+=['--remount-ro','/','--','/usr/bin/python3.12','-I','-B','-u','/entry.py']
os.execve(str(bwrap),args,{'PATH':'/usr/bin'})
