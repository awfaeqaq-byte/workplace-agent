#!/usr/bin/env node
// Only the explicit "install" command uses the network. "check" is offline.
import {execFile, spawnSync} from 'node:child_process'
import {existsSync} from 'node:fs'
import {copyFile, link, lstat, mkdir, mkdtemp, open, readFile, rename, rm} from 'node:fs/promises'
import {basename, dirname, join} from 'node:path'
import {promisify} from 'node:util'
import {
  accurateAsset, accurateRepo, inspectSpeech, punctuationAsset, speechAssets, speechDirectory as home,
  speechNative, speechRepo, verifyAsset
} from '../server/meetings/speech-assets.ts'
import {closeSpeech, transcribeSpeech} from '../server/meetings/speech.ts'

const run = promisify(execFile)
const [command = 'check', ...args] = process.argv.slice(2)
const mirror = args.includes('--mirror')
const punctuation = args.includes('--punctuation')
const accurate = args.includes('--accurate')
const source = join(import.meta.dirname, 'meeting-asr')
const models = join(home, 'models')
const puncName = 'sherpa-onnx-punct-ct-transformer-zh-en-vocab272727-2024-04-12-int8'
const puncArchive = {bytes:64717756, sha256:'c0d5aa5f8eeb686032345e180bedf39319dc2e0556781c6264bcadba8328a6e1'}

async function ensureFolder(path) {
  await mkdir(path, {recursive:true, mode:0o700})
  if (!(await lstat(path)).isDirectory()) throw Error('请使用本机普通目录，避免符号链接。')
}

async function download(url, file, asset) {
  const cached = join(home, 'downloads', basename(file))
  if (existsSync(cached)) {
    if (!verifyAsset(cached, asset)) throw Error('本地下载目录中的 ' + basename(file) + ' 校验失败，请核对来源。')
    await copyFile(cached, file)
    if (!verifyAsset(file, asset)) throw Error('复制后的 ' + basename(file) + ' 校验失败。')
    console.log('已校验并复用本机的 ' + basename(file))
    return
  }
  console.log('正在下载 ' + basename(file) + '（' + (asset.bytes/1e6).toFixed(2) + ' MB）')
  try {
    await run('curl', ['--disable','--fail','--silent','--show-error','--location',
      '--proto','=https','--proto-redir','=https','--max-redirs','6','--connect-timeout','12',
      '--speed-time','40','--speed-limit','16000','--max-time','300',
      '--max-filesize',String(asset.bytes),'--output',file,url],
    {windowsHide:true,timeout:310000})
  } catch {
    throw Error('下载 ' + basename(file) + ' 失败。请检查 curl、网络及存储空间。' +
      (mirror ? '可去掉 --mirror 重试。' : '如需使用公共镜像，请在安装命令后加 --mirror。'))
  }
  if (!verifyAsset(file, asset)) throw Error(basename(file) + ' 的 SHA-256 或大小不匹配，未启用。')
}

async function prepareModel(stage, name, asset) {
  const live = join(models, name)
  if (verifyAsset(live, asset)) return
  if (existsSync(live)) throw Error(name + ' 的校验失败。已保留原文件，请先移出该文件再重装。')
  const dest = join(stage, basename(name))
  if (name === 'punct.int8.onnx') {
    const archive = join(stage, puncName + '.tar.bz2')
    const url = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/punctuation-models/' + puncName + '.tar.bz2'
    await download((mirror ? 'https://gh-proxy.com/' : '') + url, archive, puncArchive)
    // Only extract the verified model. The release also contains executable scripts.
    const output = await open(dest, 'wx', 0o600)
    try {
      const tar = spawnSync('tar', ['-xOjf', archive, puncName + '/model.int8.onnx'], {
        stdio:['ignore',output.fd,'ignore'], windowsHide:true, timeout:45000
      })
      if (tar.status !== 0) throw Error('解压标点模型失败，请确认 tar 支持 bzip2。')
    } finally {
      await output.close()
    }
    if (!verifyAsset(dest, asset)) throw Error('解压后的标点模型校验失败，未启用。')
  } else {
    const base = mirror ? 'https://hf-mirror.com/' : 'https://huggingface.co/'
    const upstream = name === 'accurate.int8.onnx'
      ? accurateRepo + '/resolve/main/model.int8.onnx'
      : speechRepo + '/resolve/main/' + name
    await download(base + upstream, dest, asset)
  }
  await link(dest, live)
}

async function installNative(stage) {
  const lock = JSON.parse(await readFile(join(source, 'package-lock.json'), 'utf8'))
  const target = join(home, 'node_modules')
  if (!lock.packages['node_modules/' + speechNative]) throw Error('此操作系统或 CPU 架构没有匹配的语音组件。')
  if (existsSync(target)) {
    const previous = JSON.parse(await readFile(join(home, 'package-lock.json'),'utf8').catch(() => '{}'))
    for (const key of ['sherpa-onnx-node', speechNative]) {
      const id = 'node_modules/' + key
      if (!existsSync(join(home, id, 'package.json')) ||
          previous.packages?.[id]?.integrity !== lock.packages[id].integrity) {
        throw Error('本机语音组件不匹配。请将 .local/meeting-asr 移至备份位置后重新安装。')
      }
    }
    return
  }
  const manifests = ['package.json', 'package-lock.json']
  for (const file of manifests) await copyFile(join(source, file), join(stage, file))
  const windows = process.platform === 'win32'
  const bin = windows ? process.execPath : 'npm'
  const prefix = windows ? [join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js')] : []
  console.log('正在安装独立的 sherpa-onnx-node 组件，使用锁文件校验 npm 包。')
  try {
    await run(bin, [...prefix, 'ci', '--ignore-scripts', '--include=optional', '--no-audit','--no-fund',
      '--fetch-retries=1','--fetch-timeout=90000', '--registry=https://registry.npmjs.org'],
    {cwd:stage, windowsHide:true, timeout:220000})
  } catch {
    throw Error('语音组件安装失败。请检查 npm、网络和磁盘空间后重试。')
  }
  if (!existsSync(join(stage, 'node_modules', speechNative, 'sherpa-onnx.node'))) {
    throw Error('本机原生模块下载失败，请验证 npm 可访问 registry.npmjs.org 后重试。')
  }
  for (const file of manifests) await copyFile(join(stage, file), join(home, file))
  await rename(join(stage, 'node_modules'), target)
}

async function install() {
  await ensureFolder(home)
  await ensureFolder(models)
  await ensureFolder(join(models, 'test_wavs'))
  const stage = await mkdtemp(join(home, '.install-'))
  try {
    console.log('仅下载公开模型和依赖。' + (mirror ? '已选择 hf-mirror.com 和 gh-proxy.com 公共镜像。' : '使用上游官方来源。'))
    const useFull = accurate || existsSync(join(models, 'accurate.int8.onnx'))
    for (const [name, asset] of Object.entries(speechAssets)) {
      if (useFull && name === 'model.int8.onnx') await prepareModel(stage, 'accurate.int8.onnx', accurateAsset)
      else await prepareModel(stage, name, asset)
    }
    await installNative(stage)
    if (punctuation) await prepareModel(stage, 'punct.int8.onnx', punctuationAsset)
  } finally {
    await rm(stage, {recursive:true, force:true})
  }
}

async function check() {
  const status = inspectSpeech(home)
  if (!status.ready) throw Error(status.detail)
  const path = join(models, 'test_wavs/0.wav')
  if (!verifyAsset(path, speechAssets['test_wavs/0.wav'])) {
    throw Error('公开普通话自检样音缺失或已损坏，请核对 models/test_wavs/0.wav 并重新安装。')
  }
  const wav = await readFile(path)
  const idx = wav.indexOf('data') + 8
  const pcm = wav.subarray(idx, idx + wav.readUInt32LE(idx - 4))
  const started = performance.now()
  const text = await transcribeSpeech(pcm)
  const elapsed = Math.round(performance.now() - started)
  if (!text.replace(/[，。？！：、；]/gu, '').includes('大家如果对我的研究感兴趣')) {
    throw Error('样音未识别出预期内容，请重新检查模型与原生依赖。')
  }
  if ((await transcribeSpeech(Buffer.alloc(32000))) !== '') throw Error('静音自检失败。')
  console.log(status.model + ' · 离线自检通过。' + (pcm.length/32000).toFixed(1) + ' 秒公开样音，含启动用时 ' + elapsed + ' 毫秒。')
  console.log(status.detail)
}

try {
  if (command === 'install' && args.every(x => ['--mirror','--punctuation','--accurate'].includes(x))) await install()
  else if (command !== 'check' || args.length) throw Error('用法为 node scripts/meeting-speech.mjs check 或 install [--accurate] [--punctuation] [--mirror]')
  await check()
} catch (err) {
  const existing = inspectSpeech(home)
  const message = err.code ? '请检查目录权限和磁盘可用空间。' : err.message
  if (command === 'install' && existing.ready) {
    console.error('本次安装未完成。' + message + ' 当前检测到 ' + existing.model +
      '，可以运行 node scripts/meeting-speech.mjs check 确认现有组件。')
  } else console.error('本机听写未就绪。' + message)
  process.exitCode = 1
} finally {
  closeSpeech()
}
