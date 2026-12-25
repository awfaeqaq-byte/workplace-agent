"""A tiny RPC adapter for a private tmpfs. Terminal pipes only run fixed argv."""
import ast, base64, codecs, json, math, operator, os, re, resource, shlex, subprocess, sys, tempfile
from pathlib import Path

assert os.getuid()==65534 and os.getcwd()=='/work' and not Path('/mnt').exists() and not Path('/chrome').exists()
assert len(Path('/proc/net/dev').read_text().strip().splitlines())==3
resource.setrlimit(resource.RLIMIT_AS,(192*1024**2,192*1024**2))
MAX_BYTES=8*1024**2
# Command output goes to a private tmpfs file. Children inherit this kernel
# limit, so a producer cannot fill an unbounded Python buffer. One byte beyond
# the accepted size distinguishes oversized output from a valid exact fit.
resource.setrlimit(resource.RLIMIT_FSIZE,(MAX_BYTES+1,MAX_BYTES+1))

def preview(data,limit):
    # A cut inside a UTF-8 character must not turn into a replacement glyph.
    decoder=codecs.getincrementaldecoder('utf-8')(errors='replace')
    return decoder.decode(data[:limit],final=len(data)<=limit)

def filename(name):
    if (not isinstance(name,str) or not re.fullmatch(r'\w[\w. ()-]{0,111}',name) or '..' in name
        or name.endswith(('.', ' ')) or name.startswith('.') or len(name.encode())>245):
        raise ValueError('请使用工作区内的单个文件名。')
    return name
def read(name):
    name=filename(name)
    with os.fdopen(os.open(name,os.O_RDONLY|os.O_NOFOLLOW),'rb') as f:
        return base64.b64encode(f.read(MAX_BYTES)).decode()
def files():
    return [{'name':p.name,'size':p.stat().st_size} for p in sorted(Path('.').iterdir()) if p.is_file() and not p.is_symlink()]
def put(name,body):
    name=filename(name)
    raw=base64.b64decode(body,validate=True)
    if len(raw)>MAX_BYTES or len(files())>=64:raise ValueError('工作区文件已满，或单个文件超过 8 MB。')
    if name.casefold() in [r['name'].casefold() for r in files()]:raise ValueError('同名文件已存在，请另存为新名称。')
    with open(name,'xb') as f:
        try:f.write(raw)
        except OSError:
            os.unlink(name)
            raise
    return files()

ops={ast.Add:operator.add,ast.Sub:operator.sub,ast.Mult:operator.mul,ast.Div:operator.truediv,
     ast.FloorDiv:operator.floordiv,ast.Mod:operator.mod,ast.UAdd:operator.pos,ast.USub:operator.neg}
def calc(raw):
    if len(raw)>240 or not re.fullmatch(r'[0-9+*/.()% \t-]+',raw):raise ValueError('calc 支持基础四则运算。')
    def visit(node):
        if isinstance(node,ast.Constant) and type(node.value) in (float,int): value=node.value
        elif isinstance(node,ast.UnaryOp) and type(node.op) in ops:value=ops[type(node.op)](visit(node.operand))
        elif isinstance(node,ast.BinOp) and type(node.op) in ops:value=ops[type(node.op)](visit(node.left),visit(node.right))
        else: raise ValueError('不支持这个算式。')
        if abs(value)>1e90 or not math.isfinite(value): raise ValueError('数值过大。')
        return value
    return str(visit(ast.parse(raw.strip(),mode='eval').body))

flags={'ls':'laAh1rSt','cat':'nb','pwd':'','wc':'lcwmL','head':'n','tail':'n',
       'grep':'iFncvxw','sort':'nruFf','uniq':'cdiu','date':'u','echo':'n','du':'sha',
       'sha256sum':'','cut':'fcd'}
def command(line):
    if not line.strip() or len(line)>480 or re.search(r'[\r\n\x00`;&<>$\\]',line):raise ValueError('不支持重定向或脚本。')
    stages=line.strip().split('|')
    if len(stages)>4:raise ValueError('最多四段命令。')
    data=b''
    for pos,stage in enumerate(stages):
        args=shlex.split(stage)
        if not args:raise ValueError('需要完整的命令。')
        cmd=args.pop(0)
        if cmd=='calc' and not pos:
            data=(calc(' '.join(args))+'\n').encode()
            continue
        if cmd not in flags: raise ValueError('仅支持 '+', '.join(flags)+' 和 calc。')
        allowed=flags[cmd]
        argv=[]
        for token in args:
            if token.startswith('/work/') and len(token)>6:token=filename(token[6:])
            elif token in ('/work','/work/'):token='.'
            if '/' in token or '..' in token or len(token)>160:raise ValueError('只允许访问 /work 内的文件。')
            if token.startswith('-') and not (re.fullmatch('-['+allowed+']{1,6}',token) if allowed else False):
                if not (cmd in ('head','tail') and re.fullmatch(r'-n?\d{1,4}',token) or
                        cmd=='cut' and re.fullmatch(r'-(?:[fc][0-9,-]+|d.)',token)):raise ValueError('此选项不在可用范围。')
            if token=='*' and cmd not in ('grep','echo'):argv.extend(r['name'] for r in files())
            else:argv.append(token)
        if cmd=='grep' and not any(t.startswith('-') and 'F' in t for t in argv):argv.insert(0,'-F')
        # Use individual processes, no shell, expansion or command substitution.
        with tempfile.TemporaryFile(dir='/tmp') as output:
            try:
                p=subprocess.run(['/usr/bin/'+cmd,*argv],cwd='/work',env={'LANG':'C.UTF-8','TZ':'UTC','TMPDIR':'/tmp'},
                                 input=data,stdout=output,stderr=subprocess.STDOUT,timeout=2)
            except subprocess.TimeoutExpired:
                raise ValueError('执行超时。') from None
            if os.fstat(output.fileno()).st_size>MAX_BYTES:
                raise ValueError('结果过大，请缩小范围。')
            output.seek(0)
            data=output.read(MAX_BYTES)
            if p.returncode and not (cmd=='grep' and p.returncode==1):
                raise ValueError((preview(data,512) or '命令失败。').replace('/usr/bin/',''))
    return preview(data,14000)+('\n〔已截断〕' if len(data)>14000 else '')

def dispatch(r):
    if r['op']=='list':return files()
    if r['op']=='read':return read(r['name'])
    if r['op']=='put':return put(r['name'],r['data'])
    if r['op']=='command':return command(r['command'])
    raise ValueError('未知操作。')
for line in sys.stdin.buffer:
    r={}
    try:
        r=json.loads(line)
        answer={'id':r['id'],'result':dispatch(r)}
    except (ValueError,FileNotFoundError,FileExistsError) as e:
        answer={'id':r.get('id'),'error':str(e)[:520]}
    except Exception:
        answer={'id':r.get('id'),'error':'处理失败，请检查参数或剩余空间。'}
    print(json.dumps(answer,ensure_ascii=False),flush=True)
