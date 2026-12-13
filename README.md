# Kuwenta

Turn GCash histories and credit-card e-statements into a pay-period budget in your own
Google Sheet. Drop a statement in, Kuwenta reads it **in your browser**, skips lines you
already imported, pairs card payments with the money that paid them, fills in what your
rules know, and asks you to categorize the rest, one transaction at a time. Totals land in
your sheet, next to your plan, per half-month pay period.

There is no server: the page is static (GitHub Pages works) and talks only to Google
(sign-in and the Sheets API). Your statements are never uploaded anywhere.

## What it does

- **Import**: GCash transaction-history PDFs (password-protected is fine), UnionBank, BDO and
  Metrobank card statements, other cards, CSV exports, or pasted text. It checks GCash
  balances add up and flags lines to double-check.
- **No duplicates**: every line gets a fingerprint (GCash reference number, or date +
  amount + description), so overlapping statements can be imported safely.
- **Card payment matching**: "Bills Payment to BDO" in GCash and "PAYMENT - THANK YOU" on the
  BDO statement are paired. The paying side carries the budget category (for example your
  card-payment column), the card side becomes a transfer, so the payment counts once.
- **Categorize**: one card per transaction, a suggestion (from your rules or from what you
  chose last time for the same merchant), keyboard shortcuts, undo, and a “Remember” box
  that saves a rule and applies it to similar lines. Nothing fits? **+ New category** adds one
  on the spot. If it has the same name as a column of your plan, the two are linked.
- **Wallets**: what you have right now in GCash, cash and any bank account. Count your money,
  and Kuwenta shows how much went unrecorded since the last count. An ATM withdrawal or a
  transfer to your own bank moves money between wallets instead of counting as spending;
  only the fee does.
- **Payment logger** (optional, Android): logs a GCash or card payment when its alert arrives
  on your phone, and tells you what is left in that budget. See [`logger/`](logger/README.md).
- **Rules**: “description contains X → category Y”, checked top to bottom, first match
  wins (the same idea as Tiller's AutoCat for Google Sheets).
- **Dashboard**: plan vs actual per category for any pay period, spending per period
  against the plan, what still needs a category.
- **In the sheet**: your plan tab is never changed. Kuwenta adds `Transactions`,
  `Categories`, `Rules`, `App Settings`, `<your plan> Actuals` (same periods and
  columns as your plan, all SUMIFS), `Plan vs Actual` (pick a period; status per
  category and a chart) and `Wallets` (what each wallet holds now, and every count).
- **Sharing**: people you share the sheet with (as Viewer) can open the dashboard with a
  view-only sign-in.

## Set up (about 15 minutes, once)

### 1. Put the site on GitHub Pages

1. Create a **public** repository on GitHub, for example `kuwenta` (Pages on private repos
   needs a paid plan; the code holds no personal data, your data stays in your sheet).
2. Upload everything in this folder (on github.com: *Add file → Upload files*, drag the
   files and folders in, commit), or push it with git.
3. *Settings → Pages → Build and deployment*: Source **Deploy from a branch**, branch
   `main`, folder `/ (root)`, Save. After a minute the site is at
   `https://<your-username>.github.io/kuwenta/`.

### 2. Create a Google sign-in client

In the [Google Cloud console](https://console.cloud.google.com/):

1. Create a project (any name, e.g. *Kuwenta*).
2. *APIs & Services → Library*: search **Google Sheets API** and click **Enable**.
3. *Google Auth Platform → Get started*: app name *Kuwenta*, your email as support and
   contact email, Audience **External**. Create.
4. *Audience → Test users*: add your own Google account, and anyone you will share with.
   (While the app is in *Testing*, only test users can sign in. That is what you want.)
5. *Clients → Create client*: type **Web application**. Under *Authorized JavaScript
   origins* add `https://<your-username>.github.io` and, for local testing,
   `http://localhost:8080`. Create, then copy the **Client ID**
   (`…apps.googleusercontent.com`).
6. Put the Client ID in `js/config.js` (`googleClientId: '…'`) and commit it, or paste it on
   the Settings page in each browser. A client ID is not a secret.

When you first sign in Google shows “Google hasn't verified this app”. It is your own app
in testing: choose *Continue*.

### 3. Connect your sheet

> Try it on a copy first: in Google Sheets, *File → Make a copy*, and connect the copy.

1. Open your site → **Settings** → *My Google Sheet*. Paste the sheet's link (and the
   Client ID if it is not in `config.js`). **Sign in with Google** and allow access.
2. Kuwenta finds the tab that has pay periods in column A (rows like `Nov 1st Half '26`
   under a header row) and lists its columns as categories. Check the **Kind** of each:
   - *Expense*: spending (refunds reduce it)
   - *Debt Payment*: a payment to a card or loan, counted once whichever side you import
   - *Income*
   - *Transfer*: moving your own money (cash-in, paying a card you pay in full), not counted
   Columns marked 🔒 or “(auto)” are formulas and are skipped.
3. Check your accounts (GCash, each card, Cash) and the pay-period cutoff (default: 1st
   half = days 1–15). Click **Add Kuwenta tabs to my sheet**.
4. Go to **Import**.

Add categories while you categorize (**+ New category**) and wallets on the Wallets page
(**+ Add a wallet**). To rename or remove them, or to add a card, edit the `Categories` or
`App Settings` tab and reload. *Settings → Rebuild formulas* rewrites the formula tabs if
anything breaks.

Connected your sheet before the Wallets page existed? Open **Wallets** and click **Add the
Wallets tab to my sheet**. Your plan and your transactions stay as they are.

### 4. Share (optional)

1. Share the Google Sheet with the person as **Viewer**.
2. Add their Google account as a test user (step 2.4).
3. Send them the link from *Settings → Share*. They choose **View-only sign in**.

## Match the records with the money you have

1. **Count once.** On **Wallets**, type what each wallet holds right now: the balance in the
   GCash app, the cash in your pocket and at home, the bank account you withdraw from. This is
   the starting point. Older statements you import still fill in the budget, but they don't
   change today's balance, so past months don't have to add up first.
2. **Record moves as moves.** On **Categorize**, an ATM withdrawal or a transfer to your own
   bank has a *Moved to my own wallet* choice. Pick Cash or the bank, and say how much arrived
   if a fee was taken. For a move no statement will show (bank → ATM → cash), use **Move
   money** on the Wallets page.
3. **Write down the bigger cash spending** with **Add spending**. Small things can wait.
4. **Count again** weekly or on payday. If a wallet doesn't match, import its history up to
   that day first. Whatever is left can be recorded in one go, so the budget includes it.

A balance is the last count plus what came in and minus what went out after it. If you type
in a move or a payment, or your phone logged it, and its statement arrives later, the same line
is recognised and isn't counted twice. When a GCash history shows its closing balance, Kuwenta offers to save
that as a count too.

## Getting your statements

- **GCash**: in the app, open your transaction history and request it for a date range.
  GCash emails a password-protected PDF. The password is usually your last name in
  lowercase plus the last 4 digits of your mobile number.
- **Credit cards**: download the e-statement (eSOA) PDF from the bank's email or online
  banking. Kuwenta asks for the PDF password and uses it only in that tab, in memory.
- **Anything else**: CSV, or paste the lines as text.

If a statement isn't recognised, open *What was read* on the Import page: it shows the text
Kuwenta extracted, which is what a parser fix needs.

## Privacy and security

- Statements are parsed in the page with [pdf.js](https://mozilla.github.io/pdf.js/)
  (loaded from jsDelivr). Nothing is uploaded; only the transactions you approve are
  written, to your sheet.
- Google access tokens last about an hour and stay in that browser tab (sessionStorage).
- The page's Content-Security-Policy only allows connections to Google sign-in, the Sheets
  API and jsDelivr.
- Data written to the sheet is stored as plain values (never as formulas), so text in a
  statement or an alert cannot inject formulas.
- The optional payment logger is a script in your own Google account. It can open only the sheet
  it is attached to, does nothing without your secret key, and ignores one-time codes.
- Anyone who can open the sheet can read your transactions and wallet balances. Share as
  Viewer, and only with people you trust.

## Local development

```
python tools/serve.py            # http://localhost:8080
```

- App: <http://localhost:8080/> (starts with made-up demo data; nothing needs Google)
- Tests: <http://localhost:8080/tests/> (unit checks plus fictional sample statements;
  regenerate them with `python tools/make_sample_pdfs.py`, needs `reportlab` and `pypdf`)

Code map: `js/import/` statement parsers, `js/matcher.js` duplicates and payment matching,
`js/rules.js` rules and suggestions, `js/categories.js` categories, `js/budget.js` the budget
math, `js/wallets.js` balances, counts and moves between wallets, `js/google/` sign-in, Sheets
API and the tabs/formulas Kuwenta adds, `js/views/` the screens (`parts.js` holds the pieces
several of them share), `logger/` the script that logs payments from your phone.

## Limits

- Parsers were built against the general shape of these statements and tested on made-up
  samples. Real layouts vary; send a sample (redacted is fine) when one is misread.
- ATM withdrawals and bank transfers are suggested from words in the description (ATM, cash
  out, withdraw, the bank's name). If a line is worded differently, pick the wallet yourself
  once; the next similar line is suggested the same way.
- Scanned (image-only) PDFs have no text to read.
- Sorting or filtering the `Transactions` tab is fine; Kuwenta finds rows by their ID
  column, so keep that column.
