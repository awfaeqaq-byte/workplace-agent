"""Read supplied bytes in an isolated short-lived process, without Office automation."""
import base64
import csv
import datetime
import io
import json
import math
import sys
import psutil
import threading
import zipfile
from contextlib import ExitStack
from decimal import Decimal

MiB = 1024 * 1024
MAX_CHARS = 1_500_000
MAX_CELLS = 500_000


class Invalid(Exception):
    pass


def guard(event, args):
    if event in ("socket.connect", "socket.getaddrinfo", "socket.bind", "subprocess.Popen", "os.system"):
        raise PermissionError("local documents only")


def monitor():
    import os
    import time
    p = psutil.Process()
    while True:
        if p.memory_info().rss > 650 * MiB:
            os._exit(14)
        time.sleep(0.15)


def check_archive(data, ext):
    if ext == 'pdf':
        if b'%PDF-' not in data[:1024]:
            raise Invalid('文件不是有效的 PDF。')
        return
    if ext == 'xls':
        if not data.startswith(bytes.fromhex('D0CF11E0A1B11AE1')):
            raise Invalid('请检查 Excel 格式和扩展名。')
        return
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        items = z.infolist()
        if len(items) > 4500 or sum(i.file_size for i in items) > 80 * MiB:
            raise Invalid('解压后内容过大，请精简后再上传。')
        if any(i.flag_bits & 1 for i in items):
            raise Invalid('请先移除文件密码。')
        expected = {'xlsx':'xl/workbook.xml', 'xlsb':'xl/workbook.bin', 'ods':'content.xml',
                    'docx':'word/document.xml', 'pptx':'ppt/presentation.xml'}
        if expected[ext] not in z.namelist():
            raise Invalid('文件格式与扩展名不符。')
        if any(i.filename.lower().endswith('vbaproject.bin') for i in items):
            raise Invalid('请移除宏，另存为不含宏的文件。')


def display(v):
    if v is None:
        return ''
    if isinstance(v, (datetime.datetime, datetime.date, datetime.time)):
        return v.isoformat()
    if isinstance(v, float):
        if not math.isfinite(v):
            raise Invalid('表格包含非有限数值。')
        return format(Decimal(str(v)), 'f').removesuffix('.0')
    return str(v)


def section(name, rows, formulas=None):
    # Keep all rows of the populated range, including internal blank lines.
    output = io.StringIO(newline='')
    writer = csv.writer(output, delimiter='\t', lineterminator='\r\n')
    total = 0
    first = None
    for i, row in enumerate(rows, 1):
        total += len(row)
        if total > MAX_CELLS or i > 100_000 or len(row) > 1024:
            raise Invalid('工作表范围过大，请去除多余的空白行列或拆分。')
        if first is None:
            if not any(v.strip() for v in row):
                continue
            first = i
        writer.writerow(row)
        if output.tell() > MAX_CHARS:
            raise Invalid('工作表内容过长，请拆分。')
    if first is None:
        return None
    text = output.getvalue().rstrip('\r\n')
    result = dict(sheet=name, text=text, firstRow=first)
    if formulas:
        result['formulas'] = '\n'.join(formulas)
    return result


def xlsx(data):
    from openpyxl import load_workbook
    from openpyxl.xml import DEFUSEDXML
    if not DEFUSEDXML:
        raise Invalid('缺少安全 XML 解析依赖。')
    with ExitStack() as cleanup:
        def book(values):
            result = load_workbook(io.BytesIO(data), read_only=True, data_only=values, keep_links=False)
            cleanup.callback(result.close)
            return result
        source, cached = book(False), book(True)
        for ws in source.worksheets:
            if ws.sheet_state != 'visible':
                continue
            other = cached[ws.title]
            formulas = []
            def values():
                # Don't trust stale file dimensions. Sparse rows are padded only to actual data width.
                ws.reset_dimensions()
                other.reset_dimensions()
                rows = []
                width = cells = chars = 0
                for row, cache in zip(ws.iter_rows(), other.iter_rows(), strict=True):
                    line = []
                    for c, value in zip(row, cache, strict=True):
                        v = c.value
                        if c.data_type == 'f':
                            expr = getattr(v, 'text', v)
                            if not isinstance(expr, str):
                                expr = '[特殊公式]'
                            if value.value is None:
                                v = '[未缓存公式] ' + expr
                            else:
                                v = value.value
                            formulas.append(c.coordinate + ' ' + expr + (' [无缓存值]' if value.value is None else ''))
                        line.append(display(v))
                        chars += len(line[-1])
                    while line and not line[-1]:
                        line.pop()
                    rows.append(line)
                    if line:
                        width = max(width, len(line))
                    cells = width * len(rows)
                    if width > 1024 or cells > MAX_CELLS or len(rows) > 100_000 or chars > MAX_CHARS:
                        raise Invalid('工作表范围过大，请删除空白行列或拆分。')
                while rows and not rows[-1]:
                    rows.pop()
                for line in rows:
                    yield line + [''] * (width - len(line))
            yield section(ws.title, values(), formulas)


def workbook(data):
    from python_calamine import CalamineWorkbook, SheetTypeEnum, SheetVisibleEnum, CellError
    book = CalamineWorkbook.from_filelike(io.BytesIO(data))
    try:
        for meta in book.sheets_metadata:
            if meta.visible != SheetVisibleEnum.Visible or meta.typ != SheetTypeEnum.WorkSheet:
                continue
            sheet = book.get_sheet_by_name(meta.name, load_merged_cells=False)
            if sheet.height * sheet.width > MAX_CELLS or sheet.width > 1024 or sheet.height > 100_000:
                raise Invalid('工作表内容过大，请拆分。')
            rows = sheet.to_python(preserve_errors=True)
            item = section(meta.name, ([v.value if isinstance(v, CellError) else display(v) for v in row] for row in rows))
            if item and sheet.start:
                item['firstRow'] += sheet.start[0]
            yield item
    finally:
        book.close()


def document(data, ext):
    from markitdown import StreamInfo
    from markitdown.converters import DocxConverter, PdfConverter, PptxConverter
    converter = {'docx': DocxConverter, 'pdf': PdfConverter, 'pptx': PptxConverter}[ext]()
    result = converter.convert(io.BytesIO(data), StreamInfo(extension='.'+ext))
    text = result.markdown.replace('\f', '\n').strip()
    if not text:
        raise Invalid('没有可提取的文字，扫描件请先做 OCR。')
    yield dict(text=text)


def convert(files):
    total = 0
    for i, item in enumerate(files):
        try:
            ext = item['ext']
            data = base64.b64decode(item['data'], validate=True)
            check_archive(data, ext)
            reader = xlsx(data) if ext == 'xlsx' else workbook(data) if ext in ('xls','xlsb','ods') else document(data, ext)
            parts = []
            for part in reader:
                if not part:
                    continue
                size = len(part['text']) + len(part.get('formulas', ''))
                total += size
                if size > MAX_CHARS or total > 3_000_000 or len(parts) >= 48:
                    raise Invalid('内容过长或工作表超过 48 张，请拆分后再试。')
                parts.append(part)
            if not parts:
                raise Invalid('没有可读取的非空可见工作表。')
            yield parts
        except Invalid as e:
            raise Invalid(str(i) + ':' + str(e)) from None
        except (ImportError, ModuleNotFoundError):
            raise Invalid(str(i) + ':本机缺少文件解析依赖，请重新安装。') from None
        except Exception:
            raise Invalid(str(i) + ':无法解析，请检查文件是否损坏、加密或格式不符。') from None


if __name__ == '__main__':
    sys.addaudithook(guard)
    threading.Thread(target=monitor, daemon=True).start()
    try:
        payload = dict(results=list(convert(json.load(sys.stdin))))
    except Invalid as e:
        payload = dict(error=str(e))
    sys.stdout.write(json.dumps(payload, ensure_ascii=False))
