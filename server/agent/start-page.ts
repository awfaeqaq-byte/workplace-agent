import {codexEnabled} from '../chat/codex.ts'

// The address bar and the agent use the same disclosed provider. Do not
// forward the query to a second provider if the first one needs a CAPTCHA.
export const searchEngine=codexEnabled()?
  {name:'百度',url:'https://www.baidu.com/s',param:'wd'}:
  {name:'搜狗',url:'https://www.sogou.com/web',param:'query'}

export const startPage=`<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Nexus 起始页</title>
<style>
*{box-sizing:border-box}
body{margin:0;color:#173735;background:radial-gradient(ellipse at 50% 34%,#fff 12%,#f7faf8 95%);font:17px/1.6 "Microsoft YaHei","Noto Sans CJK SC",system-ui,sans-serif}
main{display:grid;place-content:center;min-height:100vh;padding:28px 22px 10vh}
h1,form,nav,a,button{display:flex;align-items:center}
h1{justify-content:center;margin:0 0 33px;gap:13px;font:700 46px/1.25 Arial,sans-serif;letter-spacing:-1.5px}
form{width:min(700px,calc(100vw - 44px));padding:9px 10px 9px 23px;border:1px solid #cbdcd5;background:white;border-radius:19px;gap:14px;box-shadow:0 10px 28px #183d3210,0 1px 3px #183d3209}
form:focus-within{border-color:#70aa9b;box-shadow:0 0 0 3px #006d5910,0 10px 28px #183d3210}
form svg{color:#64857b;flex:none}
input{min-width:0;flex:1;font:inherit;font-size:19px;background:transparent;border:0;outline:0;color:#173735}
input::placeholder{color:#799089}
button{justify-content:center;cursor:pointer;border:0;border-radius:12px;padding:9px 25px;background:#006d59;color:white;font:inherit;font-weight:600;white-space:nowrap}
button:hover{background:#005844}
nav{justify-content:center;gap:12px 27px;flex-wrap:wrap;margin-top:30px}
a{gap:8px;text-decoration:none;color:#42635a;border-radius:8px;padding:5px}
a:hover{background:#e6f3ed;color:#005844}
a:focus-visible,button:focus-visible{outline:3px solid #ed8a42;outline-offset:4px}
a span{display:grid;place-items:center;width:29px;height:29px;border-radius:8px;background:#e1efe8;color:#006d59;font:600 16px/1 Arial,sans-serif}
a:nth-child(2) span{background:#fbeadb;color:#b05221}
a:nth-child(3) span{background:#e4edf7;color:#365d80}
@media(max-width:540px){nav{gap:8px 15px}form{padding-left:13px;gap:7px}button{padding-inline:14px}input{font-size:16px}}
</style>
</head>
<body>
<main>
<h1><svg width="48" height="48" viewBox="0 0 40 40" aria-hidden="true">
<rect id="ray" x="17" y="1" width="6" height="17" rx="3" fill="#ff6025"/>
<use href="#ray" transform="rotate(36 20 20)"/>
<use href="#ray" transform="rotate(72 20 20)"/>
<use href="#ray" transform="rotate(108 20 20)"/>
<use href="#ray" transform="rotate(144 20 20)"/>
<use href="#ray" transform="rotate(180 20 20)"/>
<use href="#ray" transform="rotate(216 20 20)"/>
<use href="#ray" transform="rotate(252 20 20)"/>
<use href="#ray" transform="rotate(288 20 20)"/>
<use href="#ray" transform="rotate(324 20 20)"/>
</svg>Nexus</h1>
<form method="get" action="${searchEngine.url}" role="search">
<svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="7.5"/><path d="m16 16 5 5"/></svg>
<input type="search" name="${searchEngine.param}" placeholder="使用${searchEngine.name}搜索公开网页" aria-label="搜索网页" autocomplete="off" required>
<button type="submit">搜索</button>
</form>
<nav aria-label="常用网站">
<a href="https://zh.wikipedia.org/"><span aria-hidden="true">W</span>中文维基百科</a>
<a href="https://example.com/"><span aria-hidden="true">E</span>Example Domain</a>
<a href="https://docs.python.org/zh-cn/3/"><span aria-hidden="true">Py</span>Python 文档</a>
</nav>
</main>
</body>
</html>`
