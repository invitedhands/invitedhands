# Seven questions in every security review

This is for projects in which volunteers check changes. Every security review of code then also answers seven questions based on the EU Cyber Resilience Act. It is off until you switch it on. [The first page](cra.md) says whether this law is likely to concern you, and `invitedhands cra` looks at your project once. This switch adds questions to every security review. You can use one without the other.

One line in `.github/ai-contributions.yml`, or the point "Help with the EU Cyber Resilience Act" in the setup:

```yaml
cra: true
```

It says neither that the law applies to you nor that you comply. From then on, every security review of a change to code answers seven more questions, in our words and only about that change. Changes to documentation do not get them:

1. Does the change leave the safe settings as they were?
2. Does everything that needs a login or a permission still ask for it?
3. Are private data and secrets protected, and is no more collected than needed?
4. Does it open no way in that it does not need? Each new one is named.
5. Did a search for broken and hostile input find nothing that does harm?
6. Are updates, the record of security events and the way to delete data as good as before?
7. Is code from elsewhere named in the list of components?

A "no" stops the change, like a point on your own checklist. The answers stay in the pull request, folded up. The signed file behind them is deleted after 90 days, so save it if you need it for longer. An answer says what a review found in that change on that day. It is no test by an independent laboratory, and no promise by the volunteer.

## Security holes that are still open

Volunteers never get a hole that is still open, because issues and most of what volunteers do are public. Fix it yourself or with people you know, and tell everybody afterwards.

What a volunteer's AI finds in older code is taken out of the public text and goes only to you. Words that hide it can still slip through.
