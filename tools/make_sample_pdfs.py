"""Makes FICTIONAL sample statements in tests/fixtures/ for testing the parsers.

Every name, number and amount here is made up. Layouts imitate the general shape of a GCash
transaction history and three credit-card e-statements; they are not copies of real documents.

    python tools/make_sample_pdfs.py      (needs: pip install reportlab pypdf)
"""
import io
import os

from pypdf import PdfReader, PdfWriter
from reportlab.lib.pagesizes import A4
from reportlab.pdfgen import canvas

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'tests', 'fixtures')
W, H = A4


def money(v):
    return f'{v:,.2f}'


class Page:
    def __init__(self, title):
        self.buf = io.BytesIO()
        self.c = canvas.Canvas(self.buf, pagesize=A4)
        self.c.setTitle(title)
        self.y = H - 50

    def text(self, x, s, size=9, bold=False, right=False):
        self.c.setFont('Helvetica-Bold' if bold else 'Helvetica', size)
        (self.c.drawRightString if right else self.c.drawString)(x, self.y, s)

    def nl(self, dy=14):
        self.y -= dy
        if self.y < 60:
            self.c.showPage()
            self.y = H - 50

    def save(self, name, password=None):
        self.c.save()
        data = self.buf.getvalue()
        if password:
            reader = PdfReader(io.BytesIO(data))
            writer = PdfWriter()
            for p in reader.pages:
                writer.add_page(p)
            try:
                writer.encrypt(user_password=password, owner_password=None, algorithm='AES-128')
            except Exception:  # no crypto backend installed
                writer.encrypt(user_password=password, owner_password=None, algorithm='RC4-128')
            out = io.BytesIO()
            writer.write(out)
            data = out.getvalue()
        os.makedirs(OUT, exist_ok=True)
        with open(os.path.join(OUT, name), 'wb') as f:
            f.write(data)
        print('wrote', name, '(password: %s)' % password if password else '')


def gcash():
    p = Page('GCash Transaction History')
    p.text(40, 'GCash', 16, bold=True); p.nl(20)
    p.text(40, 'Transaction History', 12, bold=True); p.nl(16)
    p.text(40, 'JUAN DELA CRUZ'); p.nl()
    p.text(40, '+63 917 *** 4567'); p.nl()
    p.text(40, 'Date Range: 2026-11-01 to 2026-11-30'); p.nl(24)
    cols = dict(date=40, desc=135, ref=330, debit=455, credit=510, bal=565)
    for key, label in [('date', 'Date and Time'), ('desc', 'Description'), ('ref', 'Reference No.')]:
        p.text(cols[key], label, bold=True)
    p.text(cols['debit'], 'Debit', bold=True, right=True)
    p.text(cols['credit'], 'Credit', bold=True, right=True)
    p.text(cols['bal'], 'Balance', bold=True, right=True)
    p.nl(16)
    bal = 2500.00
    p.text(cols['desc'], 'STARTING BALANCE'); p.text(cols['bal'], money(bal), right=True); p.nl()
    rows = [
        ('2026-11-01 08:12 AM', 'Cash-in from UnionBank', '5012345678901', None, 20000.00),
        ('2026-11-02 09:45 AM', 'Payment to MERALCO', '5012345678902', 3412.55, None),
        ('2026-11-03 07:30 PM', 'Send Money to 0917***4521', '5012345678903', 5000.00, None),
        ('2026-11-05 12:02 PM', 'Buy Load 0918***2201', '5012345678904', 299.00, None),
        ('2026-11-07 06:15 PM', 'Payment to SM SUPERMARKET', '5012345678905', 2340.75, None),
        ('2026-11-10 10:00 AM', 'GGives payment', '5012345678906', 1450.00, None),
        ('2026-11-12 08:40 PM', 'Bills Payment to BDO Credit Card', '5012345678907', 3000.00, None),
        ('2026-11-14 09:00 AM', ['Transfer from 0917***4521 to', '0918***2201'], '5012345678908', 500.00, None),
        ('2026-11-15 05:20 PM', 'Received GCash from 0998***1100', '5012345678909', None, 4000.00),
        ('2026-11-22 01:10 PM', 'Payment to PET EXPRESS', '5012345678910', 1995.00, None),
        ('2026-11-25 09:30 AM', 'Bills Payment to Metrobank Card', '5012345678911', 2500.00, None),
        ('2026-11-28 04:44 PM', 'Send Money to 0917***4521', '5012345678912', 5000.00, None),
    ]
    tot_d = tot_c = 0
    for when, desc, ref, debit, credit in rows:
        bal = round(bal - (debit or 0) + (credit or 0), 2)
        tot_d += debit or 0
        tot_c += credit or 0
        lines = desc if isinstance(desc, list) else [desc]
        p.text(cols['date'], when)
        p.text(cols['desc'], lines[0])
        p.text(cols['ref'], ref)
        if debit:
            p.text(cols['debit'], money(debit), right=True)
        if credit:
            p.text(cols['credit'], money(credit), right=True)
        p.text(cols['bal'], money(bal), right=True)
        for extra in lines[1:]:
            p.nl(11)
            p.text(cols['desc'], extra)
        p.nl()
    p.text(cols['desc'], 'ENDING BALANCE'); p.text(cols['bal'], money(bal), right=True); p.nl()
    p.text(cols['desc'], 'Total Debit'); p.text(cols['debit'], money(tot_d), right=True); p.nl()
    p.text(cols['desc'], 'Total Credit'); p.text(cols['credit'], money(tot_c), right=True); p.nl(24)
    p.text(40, 'This is a system-generated document. Fictional sample for testing.', 7)
    p.save('sample-gcash.pdf', password='delacruz4567')


def unionbank():
    p = Page('UnionBank Credit Card Statement')
    p.text(40, 'UnionBank', 16, bold=True); p.nl(18)
    p.text(40, 'CREDIT CARD STATEMENT OF ACCOUNT', 11, bold=True); p.nl(18)
    p.text(40, 'JUAN DELA CRUZ'); p.text(330, 'Statement Date'); p.text(450, '11/08/26'); p.nl()
    p.text(40, 'Card No. 4111 XXXX XXXX 1111'); p.text(330, 'Payment Due Date'); p.text(450, '11/25/26'); p.nl()
    p.text(330, 'Total Amount Due'); p.text(560, money(14174.70), right=True); p.nl()
    p.text(330, 'Minimum Amount Due'); p.text(560, money(850.00), right=True); p.nl(24)
    p.text(40, 'Transaction Date', bold=True); p.text(120, 'Posting Date', bold=True); p.text(200, 'Description', bold=True); p.text(560, 'Amount', bold=True, right=True); p.nl(16)
    p.text(200, 'PREVIOUS STATEMENT BALANCE'); p.text(560, money(15000.00), right=True); p.nl()
    rows = [
        ('10/09/26', '10/10/26', 'GRAB FOOD MANILA', '456.00'),
        ('10/12/26', '10/13/26', 'NETFLIX.COM LOS GATOS', '549.00'),
        ('10/15/26', '10/15/26', 'S&R MEMBERSHIP SHOPPING ASEANA', '6,812.30'),
        ('10/20/26', '10/21/26', 'AGODA.COM SINGAPORE', '2,912.40', 'USD 52.10'),
        ('10/25/26', '10/25/26', 'PAYMENT - THANK YOU', '15,000.00 CR'),
        ('10/30/26', '10/31/26', 'STARBUCKS BGC TAGUIG', '395.00'),
        ('11/02/26', '11/03/26', 'CEBU PACIFIC AIR', '4,250.00'),
        ('11/05/26', '11/05/26', 'REFUND - CEBU PACIFIC AIR', '1,200.00 CR'),
    ]
    for r in rows:
        p.text(40, r[0]); p.text(120, r[1]); p.text(200, r[2]); p.text(560, r[3], right=True)
        if len(r) > 4:
            p.nl(11)
            p.text(200, r[4], 8)
        p.nl()
    p.text(200, 'TOTAL'); p.text(560, money(14174.70), right=True); p.nl()
    p.save('sample-unionbank.pdf')


def bdo():
    p = Page('BDO Credit Card Statement')
    p.text(40, 'BDO', 16, bold=True); p.text(90, 'Gold Mastercard', 11); p.nl(20)
    p.text(40, 'JUAN DELA CRUZ'); p.nl(18)
    p.text(40, 'Statement Date: November 19, 2026'); p.nl()
    p.text(40, 'Payment Due Date: December 14, 2026'); p.nl()
    p.text(40, 'Total Amount Due'); p.text(260, money(25786.05), right=True); p.nl()
    p.text(40, 'Minimum Amount Due'); p.text(260, money(1289.30), right=True); p.nl(24)
    p.text(40, 'Sale Date', bold=True); p.text(100, 'Post Date', bold=True); p.text(170, 'Transaction Details', bold=True); p.text(560, 'Amount', bold=True, right=True); p.nl(16)
    p.text(170, 'PREVIOUS BALANCE'); p.text(560, money(25500.00), right=True); p.nl()
    rows = [
        ('10/22', '10/23', 'MERCURY DRUG CORP QC', '345.50'),
        ('11/05', '11/06', 'SHOPEE PH', '1,120.00'),
        ('11/13', '11/13', 'PAYMENT - THANK YOU', '-3,000.00'),
        ('11/19', '11/19', 'FINANCE CHARGE', '1,820.55'),
    ]
    for a, b, d, amt in rows:
        p.text(40, a); p.text(100, b); p.text(170, d); p.text(560, amt, right=True); p.nl()
    p.text(170, 'TOTAL AMOUNT DUE'); p.text(560, money(25786.05), right=True); p.nl()
    p.save('sample-bdo.pdf', password='bdotest1')


def metrobank():
    p = Page('Metrobank Credit Card Statement')
    p.text(40, 'Metrobank', 16, bold=True); p.text(130, 'Titanium Mastercard', 11); p.nl(20)
    p.text(40, 'JUAN DELA CRUZ'); p.nl(18)
    p.text(40, 'STATEMENT DATE', bold=True); p.text(200, 'PAYMENT DUE DATE', bold=True); p.text(360, 'TOTAL AMOUNT DUE', bold=True); p.text(500, 'MINIMUM DUE', bold=True); p.nl()
    p.text(40, 'November 09, 2026'); p.text(200, 'November 30, 2026'); p.text(360, money(12188.00)); p.text(500, money(609.40)); p.nl(24)
    p.text(40, 'TRANSACTION DATE', bold=True); p.text(150, 'POST DATE', bold=True); p.text(230, 'DESCRIPTION', bold=True); p.text(560, 'AMOUNT', bold=True, right=True); p.nl(16)
    p.text(230, 'BALANCE FROM PREVIOUS STATEMENT'); p.text(560, money(13000.00), right=True); p.nl()
    rows = [
        ('Oct 12', 'Oct 13', 'LAZADA PH', '1,299.00'),
        ('Oct 26', 'Oct 26', 'PAYMENT RECEIVED', '(2,500.00)'),
        ('Nov 02', 'Nov 03', 'JOLLIBEE SM MEGAMALL', '389.00'),
    ]
    for a, b, d, amt in rows:
        p.text(40, a); p.text(150, b); p.text(230, d); p.text(560, amt, right=True); p.nl()
    p.save('sample-metrobank.pdf')


if __name__ == '__main__':
    gcash()
    unionbank()
    bdo()
    metrobank()
