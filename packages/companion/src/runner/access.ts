/** What an assistant is told about the functions with which it sees the project and hands in its answer. */
export const ACCESS = {
  review: `You see the project only through the function read_project. The side "after" is the project with the change applied, and "before" is the project without it. The whole change also stands near the end of this job. In it, a tab is written as → and an invisible character as \\u{...}, while read_project shows tabs as they are.

Files with instructions for agents, such as AGENTS.md, are never shown there. If the change touches one, the change in this job still shows it.

Read every file that was changed, with the change and to its end, before you accept anything. Our program notes what it has shown you, and an approval without that does not count.`,
  author: `You see the project only through the function read_project, and you write by handing in edits with hand_in. Read a file to its end before you change it. In the field files, name each file once with exactly one of these:
- edits: a list of places to change. Each has the old text, exactly as it stands in the file and long enough to occur there only once, and the new text for it.
- text: the whole text of a new file.
- remove: true, to delete the file.
Look at your own work before you finish. Hand in your edits with finished set to false first: then read_project shows the project with them as the side "after", nothing is sent yet, and later edits refer to that state. When all is right, hand in once more with finished set to true, and with an empty list of files if nothing is left to change. If something is wrong, the function says where.`,
  plan_review:
    'You see the project as it is today through the function read_project. Nobody has changed anything yet. The plan is only text. You find it below, and read_project shows the same text as the file plan.json on the side "after".',
  planner:
    'You see the project through the function read_project. You change no files and write no code: your answer is the plan.',
  all_parts:
    'For each number in the list below, a block with the name all-parts and that number stands near the end of this job. Ask for every part of the job and read all of these blocks from the first to the last line, because a review that leaves out some of them does not count.',
  answer: 'Hand in your answer with the function hand_in:',
} as const;
