# Payment logger (optional)

Logs a payment in your sheet the moment its alert arrives on your phone, and answers with
what is left in that budget:

> ₱150 · 7 Eleven
> Allowance: ₱2,150 left of ₱5,000 until Dec 15

```
GCash or bank alert → automation app on your phone → this script, in your Google account → your sheet
                                        your phone ← what is left in that budget
```

Importing your statements stays the final check. Lines your phone logged are recognised and
corrected (a fee the alert left out, for example), never added twice.

**Status:** tested with sample alerts, and it runs in a real sheet with its address switched on.
Not yet used with a real phone. The GCash wording comes from text messages it has sent before;
the card wording is a guess. Compare the first week with your statement.

## What you need

- A sheet that already has the Kuwenta tabs (*Transactions*, *Rules*, *App Settings* and so on).
- An Android phone, and an app on it that can read a notification and send a web request. The
  steps below use MacroDroid; Tasker works the same way.

## 1. Put the script in your sheet

1. Open your sheet on a computer: *Extensions → Apps Script*.
2. Delete what is in the editor, paste all of [`logger.js`](logger.js), and save.
3. Choose `setup` next to **Run** and click **Run**. Google asks for permission. It is your own
   script, so it says the app isn't verified: *Advanced → Go to …*. It asks for the spreadsheet
   it is attached to, not for your other files.
4. The log lists the accounts it can log and the time zone of your sheet. If the time zone is
   not yours, change it in the sheet under *File → Settings*.
5. Choose `tryIt` and run it. The log shows an example answer. Nothing is added.
6. *Deploy → New deployment → Web app*. Execute as **Me**, who has access **Anyone**, *Deploy*.
   Copy the **Web app URL** (it ends in `/exec`). Open it in a browser: it should say that the
   logger is on and can reach your sheet.
7. *Project Settings → Script properties*: copy the value of **KEY**.

“Anyone” means that anyone can call the address. Without the key it does nothing and tells
nothing. Treat the key like a password: don't share it and don't put it on GitHub. People you
share the sheet with can open the script too, even if they can only view the sheet, so assume
that they can see the key.

## 2. Set up your phone

Make one macro for each app that tells you about payments (GCash, your bank's app, and Messages
for texts). Button names can differ a little between versions.

1. **Trigger**: a notification is received, from that app only. Allow *Notification access*
   when Android asks.
2. **Leave out codes**: have the trigger exclude text that matches this regular expression, so
   that one-time codes stay on your phone (the script ignores them too). It looks for a code
   next to the word, because real payments may end with “never share your OTP”:

   ```regex
   (?i)\b(otp|m?pin|code)\b\D{0,30}\b\d{4,8}\b|\b\d{4,8}\b (is|as) (your|the)\b
   ```
3. **Action**: an HTTP request. Method **POST**, the web app URL, content type `text/plain`,
   and this body. Pick the title and the text of the notification from the list the app offers:

   ```
   key=YOUR KEY
   app=GCash
   title=<notification title>
   text=<notification text>
   ```

   - For texts use `app=Messages`. The title has to be the sender's name (*GCash*, *BDO* …).
   - Wait for the answer, save it in a text variable, and follow redirects (Google sends the
     answer through one).
4. **Show the answer**: if the variable isn't empty and doesn't start with `<`, display a
   notification with it. It is empty when there was nothing to log.
5. In Android's settings, let the app run in the background (battery: *Unrestricted*).

It needs no Accessibility permission. Keep that off: it would let an app read your whole screen.

## 3. Try it

Add a line `test=yes` above `text=`. You get the answer, or the reason an alert was ignored, and
nothing is added to the sheet. Pay for something small, look at the answer, then take the line
out again.

## What it does with an alert

- Money in or out with an amount in pesos becomes one line in *Transactions*, filed by your own
  rules. The transfer fee is included, as on the statement.
- Without a matching rule the line waits on the **Categorize** page. The answer then shows what
  would be left if it is like last time. Payments without a category are not in any budget yet,
  so the answer also says how many of those there are.
- One-time codes, reminders, failed payments, adverts and messages with links are ignored
  (GCash's own link under a payment is fine).
- The same alert twice, or a text message about a payment the app already reported, counts once.
- A purchase in another currency is not logged. The amount in pesos comes with your statement.
- The alert itself is not kept. The sheet gets the date, shop or number, amount and reference.

## Optional lines

| Line | What for |
| --- | --- |
| `account=My Visa` | The account to use, as named in *App Settings*. Needed when you have two cards of one bank. |
| `at=2026-12-13 15:05` | When the alert arrived, if your phone sends it later. |
| `test=yes` | Only shows the answer. |

## Change it or switch it off

- **New version of the script**: paste it, then *Deploy → Manage deployments → Edit → New
  version*. The address stays the same.
- **New key**: delete KEY in *Script properties*, run `setup` again, and copy the new one to your
  phone.
- **Off**: *Deploy → Manage deployments → Archive*, and turn off the macros.

## Limits

- It can only log what your phone gets an alert for. Cash, and payments without an alert, are
  yours to add.
- Without internet at that moment the alert is lost. The payment comes in with the statement.
- A bank can change its wording at any time. An alert with a reference number that it can't
  read is reported to you, not guessed.
