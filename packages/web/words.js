/* Written from the words of the program by packages/companion/test/cli/page-words.ts. Do not change it by hand. */
// biome-ignore format: written by a program
globalThis.ListWords = {
  "groups": [
    {
      "name": "preview",
      "title": "Finished, and only a preview, as you asked"
    },
    {
      "name": "ready",
      "title": "Ready for you"
    },
    {
      "name": "yours",
      "title": "Volunteers have not finished these. You can do it now"
    },
    {
      "name": "asks_you",
      "title": "Volunteers are stuck here. Please decide how it goes on"
    },
    {
      "name": "final_check",
      "title": "Waiting for the final check by somebody you named for it"
    },
    {
      "name": "security_review",
      "title": "Waiting for the security review by somebody you named for it"
    },
    {
      "name": "needs_you",
      "title": "Nobody can start on these before you do something"
    },
    {
      "name": "objections",
      "title": "Somebody objected. The report says why"
    },
    {
      "name": "checking",
      "title": "Being checked"
    },
    {
      "name": "went_back",
      "title": "Something serious was found, and volunteers go on with it"
    },
    {
      "name": "begun",
      "title": "Somebody is working on these"
    },
    {
      "name": "people",
      "title": "Changes that wait for somebody"
    },
    {
      "name": "waiting",
      "title": "These wait, and you have to do nothing"
    },
    {
      "name": "outdated",
      "title": "Checked before, and changed since"
    }
  ],
  "counted": [
    {
      "name": "preview",
      "ready": true,
      "one": "preview is finished",
      "many": "previews are finished"
    },
    {
      "name": "ready",
      "ready": true,
      "one": "is ready for you",
      "many": "are ready for you"
    },
    {
      "name": "objections",
      "ready": true,
      "one": "report with objections is there",
      "many": "reports with objections are there"
    },
    {
      "name": "yours",
      "ready": true,
      "one": "can be finished by you now",
      "many": "can be finished by you now"
    },
    {
      "name": "asks_you",
      "ready": true,
      "one": "asks you something",
      "many": "ask you something"
    },
    {
      "name": "final_check",
      "ready": false,
      "one": "waits for the final check",
      "many": "wait for the final check"
    },
    {
      "name": "security_review",
      "ready": false,
      "one": "waits for the security review",
      "many": "wait for the security review"
    },
    {
      "name": "needs_you",
      "ready": false,
      "one": "needs something from you first",
      "many": "need something from you first"
    },
    {
      "name": "checking",
      "ready": false,
      "one": "is being checked",
      "many": "are being checked"
    },
    {
      "name": "went_back",
      "ready": false,
      "one": "is being fixed",
      "many": "are being fixed"
    },
    {
      "name": "begun",
      "ready": false,
      "one": "is being worked on",
      "many": "are being worked on"
    },
    {
      "name": "people",
      "ready": false,
      "one": "waits for somebody",
      "many": "wait for somebody"
    },
    {
      "name": "waiting",
      "ready": false,
      "one": "waits for something else",
      "many": "wait for something else"
    },
    {
      "name": "outdated",
      "ready": false,
      "one": "changed since it was checked",
      "many": "changed since they were checked"
    }
  ],
  "what": {
    "contribution": "a change by volunteers",
    "check": "a pull request that you asked to have checked"
  },
  "ended": {
    "verified": "other people checked it, and it is ready",
    "no_objection": "nobody objected",
    "objections": "somebody objected",
    "in_progress": "being checked",
    "outdated": "there are newer commits, so the result says nothing about them"
  },
  "asked": {
    "issue": "an issue that you want help with",
    "pull_request": "a pull request that you asked to have checked"
  },
  "done": {
    "issue": "a finished change by volunteers",
    "pull_request": "a pull request that was checked"
  },
  "said_by": {
    "volunteer": "A reviewer or their AI wrote:",
    "board": "The board gives this reason:",
    "here": "Your own computer looked just now and gives this reason:"
  },
  "by_board": [
    "a serious security objection; read the report",
    "an objection that only the maintainer can read",
    "read the report"
  ],
  "read_report": "To read a whole report:",
  "look": "Worth a look:",
  "note": "Each result is about one commit. After another push it says nothing. Only you merge, on GitHub.",
  "started": {
    "issue": "a change for this issue",
    "pull_request": "a pull request that you asked to have checked"
  },
  "missing": {
    "correctness": "a look for mistakes",
    "security": "a look for security holes",
    "test_run": "a run of the tests",
    "final": "the final check"
  },
  "named": "by somebody you named for it",
  "only_tests": "Few volunteers can run your tests. With `quality.require_independent_test_run: false` in your policy they are left to your own project.",
  "under_way": [
    "waits_for_known_reviewer",
    "waits_long_for_tests"
  ],
  "finish": "One yes, and your own AI does what is missing, one check after the other. None of it counts against your weekly limit. Type this in a terminal, or ask your assistant for it:",
  "stage": {
    "writing": "waits for somebody who fixes it",
    "reviewing": "is being checked again",
    "asks_project": "waits for a word from this project",
    "put_aside": "was put aside",
    "newer": "is at a step that this version of the program does not know yet"
  },
  "counted_text": {
    "same_test_failed": "{number} of {of} versions failed the same test.",
    "same_point_again": "The same serious point came back in {number} versions.",
    "reviewers_disagree": "What one reviewer asked for, another one objected to.",
    "many_versions": "Versions so far: {number}, and something serious was open in each of them."
  },
  "reasons": {
    "tests_do_not_fit": "the tests or the checklist do not fit what was asked, or are too strict for it",
    "unclear_issue": "the issue can be read in several ways",
    "too_large": "it is too large for one change",
    "reviewers_disagree": "the reviewers do not agree with each other",
    "something_else_first": "something else in the project has to be changed first",
    "other": "more fixes will not help, for another reason"
  },
  "answer": "To see everything and choose what happens, type this in a terminal, or ask your assistant for it:",
  "step_in": "You need not do anything. To step in all the same, type this in a terminal:",
  "still_open": "Still open:",
  "the_test": "The test:",
  "no_answer": "You need not answer.",
  "named_check": "If you are one of them, your AI can do it now. Type this in a terminal:",
  "named_roles": {
    "final_check": "final",
    "security_review": "security"
  },
  "not_known_yet": "The board does not know your project yet. It looks at GitHub for the labels \"ai-contribution-welcome\" and \"ai-check-welcome\" by itself every few minutes, so it should find your project within half an hour after one was put on.",
  "many_open": "More than 100 open issues have your label, and the board sees only the oldest 100. Each newer one waits until an older one is closed or loses the label.",
  "who": {
    "implementer": "Whoever wrote it, or their AI",
    "correctness": "Whoever looked for mistakes, or their AI",
    "security": "Whoever looked for risks, or their AI",
    "test_run": "Whoever ran the tests",
    "final": "Whoever had the last look, or their AI"
  },
  "verdict": {
    "pass": "no objection",
    "fail": "found a problem",
    "inconclusive": "no clear result"
  },
  "next": {
    "nothing": "",
    "label": " When that has changed, take the label off and put it on again.",
    "push": " We look again after the next push."
  },
  "unknown": "The service answered something that this program has no words for.",
  "sentences": {
    "request_not_accepted": "The service does not accept what this program sent. Nothing was changed.",
    "unknown_address": "The service does not know this request. It may be older or newer than this program.",
    "too_large": "This is larger than the service accepts.",
    "wait_one_minute": "There were too many requests in a short time. Wait a minute.",
    "wait_ten_minutes": "There were too many requests in a short time. Wait ten minutes.",
    "too_many_new_projects": "Too many projects are being added right now. Try again in ten minutes, or add it from a connected computer.",
    "sent_twice": "This request arrived twice, and only the first one counts. Try again.",
    "changed_meanwhile": "Something changed in the meantime. Try again.",
    "github_unreadable": "GitHub could not be read just now. Nothing was changed. Try again later.",
    "work_paused": "The operator has paused all work. Nothing is lost. Try again later.",
    "submissions_paused": "The operator has paused submissions. The result is kept. Try again later.",
    "service_failed": "Something went wrong in the service. Nothing was changed.",
    "not_connected": "This computer is not connected here, or its clock is off by more than two minutes. Check the clock.",
    "disconnected": "This computer was disconnected. It can only export or delete its data.",
    "connection_refused": "This computer was not connected. The proof has to be a gist of exactly this account, with the three lines that this program shows and nothing else. If it is, try again in ten minutes.",
    "account_too_young": "The proof is right, but this GitHub account is less than a year old. It can be connected from {day} on. Nobody can make an exception, because new accounts are the easiest way to approve your own changes.",
    "account_blocked": "The people who run the service have shut this account out. If you think that this is a mistake, write to them.",
    "too_many_computers": "This account already has {number} computers. Remove one and try again.",
    "operator_only": "Only the operator of the service can do this.",
    "project_not_listed": "This project is not on the list of the service.",
    "project_not_accepted": "The operator does not accept this project.",
    "project_paused": "This project is paused here until the operator has looked at it, and for a week at most.",
    "project_not_public": "This project does not exist, or it is not public.",
    "project_moved": "This project was renamed, moved or deleted. Use its address of today.",
    "project_closed": "This project is archived, disabled or a fork, or it takes no pull requests from outside. After a correction it can take two minutes until we look again.",
    "policy_missing": "This project has no `.github/ai-contributions.yml` on its main branch. After a correction it can take two minutes until we look again.",
    "policy_has_mistakes": "The policy file of this project has a mistake, so nothing is allowed. A check of the file names it. After a correction it can take two minutes until we look again.",
    "policy_off": "This project has switched this off in its policy file. After a correction it can take two minutes until we look again.",
    "policy_forbids": "Another file in this project has rules about AI that do not allow this work. After a correction it can take two minutes until we look again.",
    "policy_for_another": "This project works with another service for AI contributions and has not invited this one. Its own policy file for this one would do that.",
    "policy_too_slow": "The policy files of this project take too long to read. Nothing was changed. Its maintainers can shorten them. The same files are tried again after an hour.",
    "rules_for_people": "This project has rules about AI that are written for people, and software cannot tell whether they allow this work. If they do, the maintainer can name that file under `guidelines` in `.github/ai-contributions.yml`. After a correction it can take two minutes until we look again.",
    "too_many_confirmations": "This project asks for more or longer confirmations than we can show to a person.",
    "nothing_waiting": "Nothing suitable is waiting right now.",
    "computer_busy": "This computer is already working on something else. Finish that first, or give it back.",
    "account_busy": "This account has reached its limit of jobs at the same time.",
    "enough_today": "This account has reached its daily limit of jobs. Thank you.",
    "waits_for_its_reviews": "The change that you wrote last still waits for its reviews. While you are new here you write one after the other. You can review meanwhile.",
    "one_job_a_day": "This account gave back its last jobs or did not finish them in time. So that enough is left for others, it gets one a day until it finishes one.",
    "kept_out": "This account gets no new job until {day}. Two different reviewers each found something dangerous in several versions that it handed in during the last 30 days. A program decided this and not a person, so it can be wrong. If you think so, write to the people who run the service. You can finish or give back what you have now, and delete your data. In your own projects nothing changes.",
    "left_in_review": "This account disconnected while a change that it wrote was in review, so it gets nothing to write until {day}. Otherwise somebody could leave whenever a reviewer objects, and begin again. You can review meanwhile, and in your own projects nothing changes.",
    "enough_from_there": "This account gave back two jobs from there today. The project may be the reason, so nobody is blamed. Tomorrow there can be more from there, and other projects are waiting now.",
    "too_many_given_back": "Too many reviews were given back today. New ones are offered again tomorrow.",
    "in_the_draw": "Reviewers are drawn by lot among all who asked in the last day, so that nobody can choose whose change they look at. This account takes part until tomorrow. What is drawn for it waits until it asks again.",
    "project_full": "This project takes nothing new for now. Its maintainer allows only so much work and so many open pull requests at the same time, and enough is there already.",
    "pull_request_cannot_be_checked": "A pull request in this project waits for a check, and we cannot check it. You cannot change that, and nothing is wrong on your computer.",
    "issue_unknown": "This issue does not exist, or it is closed.",
    "issue_taken": "Somebody is already working on this issue, or wants to.",
    "issue_being_read": "Somebody else is asking for this issue right now. Try again in a minute.",
    "issue_left_alone": "Reading this issue did not finish, so nobody gets it for an hour.",
    "issue_waits": "This issue has to wait until other work is finished.",
    "issue_not_ready": "Volunteers cannot take this issue now. Its maintainer can see the reason in their own list.",
    "issue_used_up": "Volunteers worked on this issue already. Its maintainer has to approve it again first.",
    "issue_tried_before": "This account already tried this issue. Somebody else gets the next chance.",
    "issue_asks_project": "Volunteers could not finish this change, so it waits for a word from the project. Its maintainer has a list that says what went wrong.",
    "write_again_later": "Two of your versions of this change came back. Somebody else can go on at once, and your account can write it again after a day.",
    "wants_a_plan": "The maintainer asked for a suggestion how to split this issue. Only people who agreed to write such plans get it.",
    "not_on_their_list": "This project decides whose work with AI it takes, and this account is not among them. Its maintainer can change that.",
    "person_has_to_sign": "This project wants a person to sign for each change, and your computer works by itself. Start a job yourself to help there. Reviews are possible either way.",
    "other_assistant": "This project takes work only from certain assistants, and yours is not one of them. Choose another assistant or another project.",
    "enough_from_you": "This project takes only so much work from one person in a week. Nothing is lost. Try again in a few days.",
    "not_invited": "This project opened only a part of its work to AI, and this is not in it.",
    "job_gone": "This job no longer belongs to this computer. Stop and discard it.",
    "person_goes_first": "Somebody wrote under this issue that they want to do it themselves. People go first, so this job has ended. It does not count against this account.",
    "own_checks_later": "Volunteers come first. From {day} on you can do the checks of this change yourself, because this is your project.",
    "own_checks_never": "The policy of this project leaves the checks to volunteers, however long that takes. The setting is `quality.own_checks_after_days`.",
    "own_checks_not_yours": "This account may not finish the checks here. The owner of the project can do that, whoever put the label on, and the people under `quality.trusted_reviewers` and `quality.security_reviewers`, as long as they have rights in the project.",
    "other_kind_of_job": "This job is of another kind. Nothing was taken.",
    "statement_refused": "The signed statement does not fit this job, so it was not taken.",
    "other_result_before": "This job already has a different result, and the first one counts.",
    "setup_not_known": "This was not made with a published standard setup, so it cannot count. Update this program and use its standard setup.",
    "against_itself": "Your own statement speaks against this change, so nobody else is asked to review it. Correct the change first, or give the job back.",
    "same_change": "This is the same change as before. Correct what the reviewers found first.",
    "only_simulated": "This is a simulation, so nothing of it reaches a real project.",
    "approval_incomplete": "This approval leaves out something that this job asks for, so it was not taken.",
    "names_a_flaw_elsewhere": "This names a flaw that can be in code that is merged already, and an approval is public. Only the maintainer may read about it, so it has to be left there for them.",
    "remark_is_about_the_change": "A remark for the maintainer is about a place that this change touches. It belongs into the review itself.",
    "answer_too_old": "This change has moved on since you read about it. Read it again first.",
    "answer_not_needed": "Nobody waits for a word about this change now.",
    "answer_not_yours": "This account may not decide about this change. The owner of the project can do that, whoever put the label on, and the people under `quality.trusted_reviewers`, as long as they have rights in the project.",
    "no_such_task": "There is no such work for this computer.",
    "preview_only": "This project only wants previews for now. Everybody can look at the result for a while, without your name on it, and nothing is sent to the project.",
    "not_ready_to_send": "This work cannot be sent now, because it is not finished or has ended.",
    "wanted_no_more": "This result can no longer be sent, because the project has changed. The work was stopped.",
    "in_the_way_now": "Something in the project is in the way right now. The result is kept for a while. Try again later.",
    "maintainer_has_enough": "This maintainer still has enough to look at. The result is kept. Try again when that is done.",
    "enough_this_week": "This project has reached its number of pull requests for this week. The result is kept. Try again in a few days.",
    "needs_a_person": "This project wants a person who read the change and answers for it. Nothing was sent. Look at the work again.",
    "needs_more_confirmations": "This project wants the person who sends the change to confirm its own sentences first. Nothing was sent. Look at the work again: it has all of them.",
    "pull_request_open": "Pull request #{number} is open for this work already.",
    "not_the_pull_request": "Pull request #{number} is not the one that was allowed for this work.",
    "nothing_allowed": "No pull request was allowed for this work.",
    "somebody_opens_it": "Another volunteer is opening the pull request of this change right now. If it does not come, you can do it in half an hour.",
    "only_writer_sends": "Only the account that wrote this change can open its pull request, because the project wants a person who signs or confirms something.",
    "nothing_to_open": "No finished change waits for somebody who opens its pull request.",
    "opening_for_known": "Only accounts that have helped here before open pull requests for changes that others wrote.",
    "closed_what_they_opened": "This account closed a pull request again that it opened for somebody else. So it opens none for others for {number} days.",
    "no_such_result": "There is no verified result with this code.",
    "work_stopped": "The work was stopped before a pull request was opened, so this result no longer counts.",
    "result_withdrawn": "This result does not count any more, because somebody who took part was blocked or deleted their data. Treat the change as unverified.",
    "no_report": "There is no report for this commit. If a check was asked for, the list of the project says whether something is in the way.",
    "plan_not_wanted": "Nobody asked for a plan for this issue. A new label can take ten minutes until it is seen here.",
    "no_plan_left": "There is no plan for this issue: nobody managed to write one, or it was deleted after 90 days. If it should be tried once more, take the label off and put it on again.",
    "nothing_for_you": "There is nothing here for this account. Either no reviewer left something for the maintainer, or this account may not approve work in the project. It can be read by people who have rights in the project today, and who are named under `tasks.approvers` or, without names there, put the label on. The owner of a personal project can always read it.",
    "locked": "It is locked. Unlock it, and it can start.{next}",
    "assigned": "It is assigned to somebody. It can start when nobody is assigned.",
    "wanted_by_somebody": "Somebody wrote that they want to do it themselves. Assign them, or take the label off and put it on again if volunteers should do it.",
    "other_pull_request": "Another open pull request is about it already.",
    "blocked": "It is blocked by another issue. It can start when that one is closed.",
    "split_already": "It is split into parts already, so nobody has to plan it. Put your label for work on the parts.",
    "split_into_parts": "It is split into parts, and each part is a job of its own. Put the label on the parts.",
    "history_too_long": "It has so many events that we cannot check who approved it. Open a new one with the same text.{next}",
    "text_too_long": "Its text is too long for us. Shorten it. An edit ends the approval, so afterwards take the label off and put it on again.",
    "text_too_long_shown": "The way GitHub shows it, its text is too long for us, usually because of very many links or names. Take some out. An edit ends the approval, so afterwards take the label off and put it on again.",
    "text_unreadable": "We cannot read its text the way GitHub shows it, usually because lists or quotes stand very deep inside each other. Write it in a simpler way. An edit ends the approval, so afterwards take the label off and put it on again.",
    "text_hides_characters": "Its text has characters that nobody can see. Remove them. An edit ends the approval, so afterwards take the label off and put it on again.",
    "text_unusable": "We cannot use its list of \"Acceptance criteria\": a part is folded away, crossed out, a formula or a quote, is too long, or is no point of the list. Write it as a plain list. An edit ends the approval, so afterwards take the label off and put it on again.",
    "text_about_security": "Its text reads like a security problem, and volunteers do not get those. If it is none, use other words. An edit ends the approval, so afterwards take the label off and put it on again.",
    "too_many_criteria": "Its list of \"Acceptance criteria\" has more than 20 points. Make it shorter, or split the issue. An edit ends the approval, so afterwards take the label off and put it on again.",
    "no_criteria": "It has no list under the heading \"Acceptance criteria\", so nobody could tell when it is done. Add one. An edit ends the approval, so afterwards take the label off and put it on again.",
    "label_excludes": "It has a label that volunteers never get. Take that label off.{next}",
    "label_by_program": "A program put the label on, and only a person can approve. Take it off and put it on yourself.{next}",
    "label_by_other": "Whoever put the label on is not in the list `tasks.approvers` of your policy. Somebody on that list has to do it.{next}",
    "label_from_template": "The label came with the text when it was opened, which a template does for anybody. Please take the label off and put it on again.",
    "edited_after_label": "Its text was edited after you approved it. If you agree with it, take the label off and put it on again.",
    "edited_by_author": "Its author edited it after your policy named it by number. Approve the new text with a label.",
    "kind_unclear": "We cannot tell what kind of work it is. Add exactly one of the labels `bug`, `tests`, `documentation` or `improvement`.",
    "work_not_asked": "Your policy does not ask for work on issues, so this label does nothing. If you want help with issues, name at least one kind of work under `tasks.types`.",
    "kind_not_accepted": "Your policy does not accept this kind of work. Add it under `tasks.types`, or choose another label for the kind.",
    "tried": "Volunteers tried it already. If somebody should try once more, take the label off and put it on again.",
    "put_aside": "Volunteers could not finish it, and nobody of this project said within 14 days how it should go on. If somebody should try once more, take the label off and put it on again.",
    "dropped": "Somebody of this project dropped it. If somebody should try once more, take the label off and put it on again.",
    "refused_by_assistant": "The assistant of a volunteer could not work on this, so nobody else gets it. That can be a mistake. If somebody should try once more, change its text first, then take the label off and put it on again.",
    "too_large_as_a_whole": "No volunteer can read all parts of this goal together, because more than half of the changed files are too large or are not text. So nobody can finish this last part here. Please do it yourself, and look at all parts together.",
    "tests_did_not_work": "Your tests did not work on the computer of a volunteer, before anything was changed. Others can still try it. The command `policy try` runs your tests the way volunteers do.",
    "tests_never_worked": "Your tests did not work for volunteers, before anything was changed, so nobody else gets it. The command `policy try` runs your tests the way volunteers do. When they work, take the label off and put it on again.",
    "maybe_taken": "Somebody else may be working on it already, here or with another service.",
    "comes_last": "This is one part of a larger goal, and somebody is working on every other part that is open. One part has to come last, because its reviewers look at all parts together. It can start when the others are finished.",
    "just_changed": "It was changed a short time ago, so it has to wait.",
    "changed_after_label": "It was changed after you put the label on. If it should be checked, take the label off and put it on again.",
    "issue_not_read": "Reading it did not finish, probably because its text is unusual or very long. A shorter one helps.",
    "pull_request_not_read": "Reading it did not finish, probably because it is too large. Its author can split it into smaller ones.",
    "github_did_not_show_it": "GitHub could not show it when we last looked.",
    "waits_long_for_tests": "It waits for a volunteer who can run your tests. Few can. With `quality.require_independent_test_run: false` in your policy nobody has to, and the tests are left to your own project.",
    "waits_for_known_reviewer": "It waits for a reviewer whom we have known for a while, and there are few of them so far. When nobody comes, your own AI can finish the checks after the days in your policy: `quality.own_checks_after_days`, or 7 when it does not say.",
    "waits_for_final_check": "It is finished, and others checked it. Now it waits for the final check by somebody on your list of trusted reviewers.",
    "pull_request_too_large": "It is too large for a check: too many files or lines, or one very large file. Its author can split it into smaller ones.{next}",
    "pull_request_protected": "It changes files that control what is installed, run or permitted in this project, so a person has to check it.{next}",
    "pull_request_odd_file": "It has a file that we do not check: a link, a submodule, a program, Git LFS, something that is not text, or a name or permissions that are not safe.{next}",
    "pull_request_incomplete": "GitHub did not show all of it, or its changed files do not fit together, so something could be missed.{next}",
    "pull_request_empty": "It changes no files.{next}",
    "pull_request_untestable": "It changes code, and your policy names no way to test code.{next}",
    "pull_request_title": "Its title or the name of a branch is too long, or has characters that nobody can see.{next}",
    "other_reason": "Something is in the way that this list cannot name. A check of your policy file may show it.{next}"
  }
};
