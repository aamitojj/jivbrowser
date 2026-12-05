"""Generate image-only ("scanned") PDF fixtures for the OCR tests. No text layer: each page is one raster image.
Run: python3 scripts/make_scan_fixtures.py  (needs Pillow + DejaVu fonts)."""
import os, random
from PIL import Image, ImageDraw, ImageFont, ImageFilter

OUT = os.path.join(os.path.dirname(__file__), '..', 'tests', 'fixtures', 'files')
FONT = '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'
BOLD = '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'
random.seed(7)

def page(lines, dpi=200):
    w, h = int(8.27 * dpi), int(11.69 * dpi)  # A4
    im = Image.new('L', (w, h), 250)
    d = ImageDraw.Draw(im)
    y = int(0.8 * dpi)
    for text, size, bold, *font in lines:
        f = ImageFont.truetype(font[0] if font else (BOLD if bold else FONT), int(size * dpi / 72))
        d.text((int(0.8 * dpi), y), text, fill=25, font=f)
        y += int(size * dpi / 72 * 1.9)
    # light scanner noise + slight blur + tiny rotation, like a real scan
    px = im.load()
    for _ in range(w * h // 400):
        x, yy = random.randrange(w), random.randrange(h)
        px[x, yy] = random.choice((200, 215, 230))
    im = im.rotate(0.4, fillcolor=250, resample=Image.BICUBIC).filter(ImageFilter.GaussianBlur(0.5))
    return im.convert('RGB')

bank1 = page([
    ('ACME BANK LTD - ACCOUNT STATEMENT', 16, True),
    ('Account holder: Jane Marie Doe', 12, False),
    ('Account number: XXXX-XXXX-4821', 12, False),
    ('Statement period: 01/07/2026 - 30/09/2026', 12, False),
    ('Currency: INR', 12, False),
    ('Opening balance: 410,000.00', 12, False),
    ('Salary credit ACME SOFTWARE PVT LTD 150,000.00', 12, False),
])
bank2 = page([
    ('ACME BANK LTD - page 2', 14, True),
    ('Closing balance: 652,340.50', 12, False),
    ('Average monthly balance: 520,000.00', 12, False),
    ('This is a computer generated statement (TEST FIXTURE).', 10, False),
])
bank1.save(os.path.join(OUT, 'bank_statement_scanned.pdf'), save_all=True, append_images=[bank2], resolution=200.0)

visa = page([
    ('VISA GRANT NOTICE', 16, True),
    ('Visa type: Standard Visitor', 12, False),
    ('Holder: DOE, JANE MARIE', 12, False),
    ('Issued: 2023-05-02 Valid until: 2023-11-02', 12, False),
    ('Country: United Kingdom', 12, False),
    ('(TEST FIXTURE - not a real visa)', 10, False),
])
visa.save(os.path.join(OUT, 'previous_visa_scanned.pdf'), resolution=200.0)

# Bilingual (Hindi + English) scanned page for the eng+hin OCR test. Needs Pillow with raqm (complex script shaping)
# and a Devanagari font; skipped otherwise.
DEVA = '/usr/share/fonts/truetype/sand-box/google/Mukta/Mukta-Regular.ttf'
from PIL import features
if os.path.exists(DEVA) and features.check('raqm'):
    hi = page([
        ('आवेदक का विवरण / APPLICANT DETAILS', 16, True, DEVA),
        ('नाम: जेन मैरी डो', 14, False, DEVA),
        ('Name: Jane Marie Doe', 12, False),
        ('पता: नई दिल्ली, भारत', 14, False, DEVA),
        ('Passport No: Z1234567', 12, False),
        ('(TEST FIXTURE)', 10, False),
    ])
    hi.save(os.path.join(OUT, 'hindi_english_scanned.pdf'), resolution=200.0)
else:
    print('skipped hindi fixture (no raqm or Devanagari font)')
print('ok')
