"""Wire the Chrome CDP pipe to this child process. No debug TCP port."""
import os
from pathlib import Path

assert os.getuid()==65534 and not Path('/mnt').exists() and not Path('/work').exists()
assert len(Path('/proc/net/dev').read_text().strip().splitlines())==3
os.dup2(0,3,inheritable=True)
os.dup2(1,4,inheritable=True)
os.dup2(2,1)
null=os.open('/dev/null',os.O_RDONLY)
os.dup2(null,0)
exe='/chrome/chrome-headless-shell'
# Keep Chromium's renderer sandbox inside the outer networkless namespace.
os.execv(exe,[exe,'--remote-debugging-pipe','--disable-setuid-sandbox','--user-data-dir=/tmp/profile',
             '--headless','--disable-gpu','--disable-dev-shm-usage','--disable-extensions',
             '--no-first-run','--disable-background-networking','--disable-breakpad',
             '--disable-sync','--disable-component-update','--disable-default-apps',
             '--disable-client-side-phishing-detection','--disable-popup-blocking',
             '--disable-renderer-backgrounding','--disable-background-timer-throttling',
             '--disable-backgrounding-occluded-windows','--no-default-browser-check',
             '--disable-features=Translate,MediaRouter,OptimizationHints,AutofillServerCommunication',
             '--mute-audio','--lang=zh-CN','--window-size=1120,720','--hide-scrollbars','about:blank'])
