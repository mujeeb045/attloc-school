# WhatsApp and SMS templates

Attloc sends school messages from one shared WhatsApp number (and one DLT sender for SMS).
Nobody reads replies there, so every template ends by sending parents to the school's own
phone (Mujeeb, 20 Dec 2026). Forwarding replies into the school's Concerns inbox is in the
sprint 1 backlog.

Submit these to Meta (category Utility, language English) and register the SMS ones on DLT
under the same names. The code fills the variables in this order
(`packages/db/src/paid-messages.ts`):

| Variable | Value                                                                |
| -------- | -------------------------------------------------------------------- |
| `{{1}}`  | School name                                                          |
| `{{2}}`  | Message title                                                        |
| `{{3}}`  | Message text (no new lines; up to 900 characters, 120 on SMS)        |
| `{{4}}`  | School phone from Settings > School, or "the school office" if blank |

Last line of every template:

> This number does not take replies. To contact {{1}}, call {{4}}.

## Sign-in code (authentication)

**attloc_otp** is category **Authentication**, not Utility. Meta fixes its wording
("<code> is your verification code."), so the no-reply line doesn't apply. Settings:

- Copy code button.
- "For your security, do not share this code" on.
- Expires in 5 minutes.

The code sends the code twice, in the body and in the button (`MetaWhatsAppSender.sendCode`).
Sign-in codes went to WhatsApp on 27 Dec 2026, and the SMS OTP template waits for DLT.

## Templates

**attloc_notice**

> {{1}}: {{2}}
>
> {{3}}
>
> This number does not take replies. To contact {{1}}, call {{4}}.

**attloc_absence**

> {{1}}: {{2}}
>
> {{3}}
>
> If this is a mistake or your child is on leave, please let the school know. This number does
> not take replies. To contact {{1}}, call {{4}}.

**attloc_fee_reminder**

> {{1}}: {{2}}
>
> {{3}}
>
> You can pay at the school office or in the Attloc app. This number does not take replies. To
> contact {{1}}, call {{4}}.

**attloc_receipt**

> {{1}}: {{2}}
>
> {{3}}
>
> This number does not take replies. To contact {{1}}, call {{4}}.

**attloc_urgent**

> URGENT from {{1}}: {{2}}
>
> {{3}}
>
> This number does not take replies. To contact {{1}}, call {{4}}.

**attloc_app_invite** (paid by Attloc, Marketing category may be required by Meta)

> {{1}}: {{2}}
>
> {{3}}
>
> This number does not take replies. To contact {{1}}, call {{4}}.

SMS (DLT) copies use the same text; DLT needs each variable written as `{#var#}` when you
register it.
