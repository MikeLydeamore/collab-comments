"""Build word-suggestions.docx: reviewer edits laid out the way Word writes them
with Track Changes on (w:ins/w:del runs inside ordinary paragraphs).

    quarto pandoc any.md -o base.docx   # supplies styles and package parts
    python3 build-word-suggestions.py base.docx word-suggestions.docx
    quarto pandoc word-suggestions.docx --track-changes=all -t json \\
      | python3 -m json.tool --indent 1 > word-suggestions.json
"""
import sys
import zipfile

src, out = sys.argv[1], sys.argv[2]
W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
DATE = 'w:date="2026-02-01T00:00:00Z"'


def r(text, bold=False):
    props = '<w:rPr><w:b/></w:rPr>' if bold else ''
    return f'<w:r>{props}<w:t xml:space="preserve">{text}</w:t></w:r>'


def d(text, author='Rev', bold=False):
    props = '<w:rPr><w:b/></w:rPr>' if bold else ''
    return f'<w:del w:id="1" w:author="{author}" {DATE}><w:r>{props}<w:delText xml:space="preserve">{text}</w:delText></w:r></w:del>'


def i(text, author='Rev'):
    return f'<w:ins w:id="2" w:author="{author}" {DATE}><w:r><w:t xml:space="preserve">{text}</w:t></w:r></w:ins>'


paras = [
    r('Some ') + d('very ') + r('plain words.'),                  # deletion
    r('Here and ') + i('extra ') + r('text.'),                    # insertion
    r('A ') + d('big') + i('small') + r(' dog barked.'),          # replacement
    r('The end') + i(' is added.'),                               # insertion at block end
    r('The colo') + d('u') + r('r red.'),                         # mid-word edit
    r('One ') + d('two', 'Ann') + i('three', 'Bob') + r(' four.'),  # two reviewers
    i('A whole new paragraph.'),                                  # whole paragraph
    r('Text ') + r('bold', True) + d(' words', bold=True) + r(' end.'),  # formatted text
]
body = ''.join(f'<w:p>{p}</w:p>' for p in paras)
doc = f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document {W}><w:body>{body}<w:sectPr/></w:body></w:document>'
zin = zipfile.ZipFile(src)
zout = zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED)
for item in zin.infolist():
    data = zin.read(item.filename)
    if item.filename == 'word/document.xml':
        data = doc.encode()
    zout.writestr(item, data)
zout.close()
