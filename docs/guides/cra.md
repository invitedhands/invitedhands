# Help with the Cyber Resilience Act

The Cyber Resilience Act (CRA) is an EU law about the security of products with software in them. Open-source projects of private people are usually outside, as long as the software itself earns no money. Look for your situation in the table: you need to install nothing for that.

This page explains what the EU says about cases like yours. It is no legal advice, and it does not tell you whether your project complies.

## Does it concern you?

It depends on whether people in the EU get your software, and not on where you live. A website, or a program that people only open in their browser, is usually outside. After that, most of it depends on one question: does anybody have to pay, or give something else, for the software, its updates or its fixes?

| Your situation | What the law most likely asks |
| --- | --- |
| **No, and you publish it as a private person.** The code is public and has an open-source licence. Everybody gets the same software, updates and fixes for free, also the finished program. Nobody pays you for something through it, such as your online service. Donations, sponsors and paid help such as support or training are fine. There are no ads, and people do not have to give data about themselves | Most likely nothing, for this project |
| **No, and an organisation keeps it going for years** for companies that use it or build it into their products, also if that is only your own company. The code is public and has an open-source licence. An organisation is a company such as a Ltd or a GmbH (also with one person), a foundation, a registered association or a public office. A group at GitHub alone is none | A little, from 11 December 2027, as a "steward": written rules for security, answers to the authorities and some reports. There are no fines for stewards under this law, but an authority can require corrections |
| **Yes, people have to pay.** This includes a finished program that costs money in an app store, fixes that customers get earlier or for older versions, and support as part of a paid edition. It also includes free software when it shows ads, when people pay you for something through it, such as your online service, or when they can use it only if they give data about themselves | A lot, as the "manufacturer" of that version, also as a private person. The duty to [report attacks](#if-you-are-a-manufacturer) has applied since 11 September 2026, and most of the rest starts on 11 December 2027. Get advice. We can help with the smaller part |
| **Your licence asks for money or work, or forbids some uses.** MIT, Apache and GPL do not | Unclear. Such a licence is probably not open source in the sense of this law, so you could have the duties of a manufacturer. Ask a lawyer before you use it |

The law looks at each version. A company can be the manufacturer of its paid version and the steward of its free open-source one. Help from volunteers does not change your answer.

- **No licence yet:** add one first. The first two rows are only for open-source software. If your code is not meant to be open and you give it away as a part of your business, the fourth row counts.
- **An organisation that does not keep the software going,** or whose software is not meant for companies, most likely has to do nothing for it (point 74 of the guidance).
- **A non-profit organisation** whose own rules say that all money left after costs goes to its purpose is no manufacturer, also when people pay. For it the second row counts (points 66 and 77).
- **People pay for your help and get the software with it:** if the price only covers your costs, a reasonable living included, you may be outside (point 58). A price for the software itself does not fall under this.

Where this comes from: the EU Commission's [guidance of 2026](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=OJ:C_202606013), points 40 to 66 and 87, for stewards points 69 to 84, and its [page about open source](https://digital-strategy.ec.europa.eu/en/policies/cra-open-source). The guidance is not binding. In the end, courts decide. No lawyer has checked this page. On 29 December 2026 an AI compared its articles, dates and deadlines with the [official text](https://eur-lex.europa.eu/eli/reg/2024/2847/oj/eng) and its English corrections. A law can change, so look there before you rely on a date.

### An answer for companies

For a project of which the law most likely asks nothing. Copy it, change it, send it. If you have a contract with this company, look there first. `invitedhands cra` fills in the link.

> Thank you for asking. This is free software, and there is no contract between us, so I do not fill in forms about it. What we publish about its security is here: (link to your `SECURITY.md`). If you find a security hole or have a fix, please send it there.
>
> The EU's Cyber Resilience Act leaves this check to the company that builds a component into its product (Article 13(5)). It also asks that company to report holes to the project and to share its fixes (Article 13(6)). Both apply from 11 December 2027. The EU Commission explains both in point 88 of its guidance C/2026/6013.

## Let the program look at your project

[Install it](supporters.md#or-in-the-terminal-and-other-assistants), and run this in the folder of your project:

```sh
invitedhands cra
```

If you prefer buttons, press "EU law" on the page of `invitedhands open`. It asks two questions, for an organisation three, and has examples in case you are not sure. Then it says what the law most likely asks of you, with the source, and shows what companies look for and what is missing in your project.

It can write two short files with you, `SECURITY.md` and `SUPPORT.md`. Organisations and manufacturers get a third one with written rules, `SECURITY-RULES.md`. You read and change the text before you save it, and files that are there already stay as they are.

You need no volunteers, no noticeboard and no account with us for it. No AI is used, and your answers stay on your computer.

**Later:** The answer changes when somebody has to pay, when the software shows ads, when people pay you for something through it or have to give data about themselves, or when a company, also your own, or an association takes it over. Run it again then. Organisations and manufacturers do that once more in June 2027, half a year before most of the law begins. Whoever starts it again after some time is asked first whether the old answers are still right. Nothing runs by itself, so put these days, and a month until which you promised fixes, into your own calendar.

## Why do it when the law asks nothing of you?

Companies that use your project will ask about its security. If the answers are already in your project, you send one link and fill in no forms.

From 11 December 2027, a company that builds your project into its product has to tell you about holes that it finds in it, and share its fix if it made one ([Article 13(6)](https://eur-lex.europa.eu/eli/reg/2024/2847/oj/eng#art_13)). It looks into `SECURITY.md` to see where to send it.

## What else helps

These four things help companies most, and you can do them right away:

| What | How |
| --- | --- |
| A private way to report a hole | A file `SECURITY.md`, and [private reports](https://docs.github.com/en/code-security/security-advisories/working-with-repository-security-advisories/configuring-private-vulnerability-reporting-for-a-repository) switched on at GitHub. Volunteers can never change this file, because a wrong address in it would send holes to an attacker |
| For how long you fix holes | A file `SUPPORT.md`. "Only the newest version gets fixes. We promise no date" is a good answer for a free project |
| What changed in each version | Release notes that name fixed holes, and an [advisory](https://docs.github.com/en/code-security/security-advisories/working-with-repository-security-advisories/about-repository-security-advisories) for each |
| What it is built from | A list of components. GitHub can [write one](https://docs.github.com/en/code-security/supply-chain-security/understanding-your-software-supply-chain/exporting-a-software-bill-of-materials-for-your-repository) as it is today. A manufacturer needs one with each release, and does not have to publish it |

The rest depends on what the law asks of you:

| What | Free project | Steward | Manufacturer |
| --- | --- | --- | --- |
| What the software is for, and what it is not for | useful | useful | needed |
| Written rules for security, with a date and an owner. `invitedhands cra` has words for them | skip | needed | needed |
| A page about what could go wrong (a threat model), approved by a named person. It is a beginning for the assessment of the risks that the law asks for. If you keep it in the project, everybody can read it, so do not name a hole that is not fixed yet | skip | useful | needed |
| Tests and reviews for each release | useful | useful | needed |
| Where possible, security fixes in a release of their own, without new features | skip | useful | needed |
| How to set it up safely, update it and remove it with its data | skip | useful | needed |
| [Warnings](https://docs.github.com/en/code-security/dependabot/dependabot-alerts/about-dependabot-alerts) about components, two-step login, a main branch that nobody can change without a pull request, a licence | useful | useful | useful |

If your project invites volunteers, they can write the page about updating and removing it. `invitedhands cra` has the text of an issue for it. You read it, create it at GitHub and add your label, like for any other work. Tests and the page about setting up can lead somebody's AI to a hole, so we offer no issue for them until such a remark reaches only you.

## If you are a manufacturer

What we help with is the smaller part. You also need an assessment of the risks, a signed declaration, the CE mark (the sign on products that they keep the rules of the EU), papers that you keep for at least ten years, and free fixes.

Since 11 September 2026 you also have to report two things to the authorities, for software that you sold before that day as well ([Articles 14](https://eur-lex.europa.eu/eli/reg/2024/2847/oj/eng#art_14), [69(3)](https://eur-lex.europa.eu/eli/reg/2024/2847/oj/eng#art_69) and [71(2)](https://eur-lex.europa.eu/eli/reg/2024/2847/oj/eng#art_71)):

| What happened | First warning | Second report | Last report |
| --- | --- | --- | --- |
| Attackers use a hole in your software | within 24 hours | within 72 hours | 14 days after there is a fix or another way to reduce the harm |
| A severe incident that affects the security of your software | within 24 hours | within 72 hours | one month after the second report |

The 24 and the 72 hours both begin when you become aware of it. You also have to tell the users who are affected. Our program sends no reports and does not tell you when you have to send one, so call your lawyer the same day.

You report in one place, [ENISA's Single Reporting Platform](https://www.enisa.europa.eu/cra-srp/). You need an EU Login with a second factor, so create that before you need it.

---

Do volunteers check changes in your project? [Seven questions in every security review, and what happens to security holes that are still open](cra-in-reviews.md).
