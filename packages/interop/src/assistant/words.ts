/**
 * Every sentence that the assistant gets from the three functions. They are part of the released program, and the
 * number of the recipe covers them. Only numbers are ever filled in, so that no word of a stranger can stand in one.
 */
export const WORDS = {
  next_job:
    'Gives you your job: what to do, the rules and everything you need to know about it. A long job comes in several parts, and then the answer says so. Ask for all of them before you begin.',
  part: 'The number of the part, from 1. Leave it out for the first one.',
  read_project:
    'Shows the project that the job is about. Ask for exactly one of these: `files`, `folder`, `find` or `name`. It knows nothing but the public files of this project.',
  side: 'Which state of the project: `before` or `after` the change. If you leave it out, you get the state that you have to judge or to change.',
  files: 'The whole names of up to 20 files, as they stand in the job or in an answer of this function.',
  from: 'Where to go on: with `files` the first line to show of the first file, with `folder` or `name` the number of the first name.',
  folder: 'The whole name of a folder, to get the names in it. An empty text is the top of the project.',
  find: 'Words to look for in the files, exactly as they are written there. This is no pattern.',
  name: 'Letters in the name of a file or in the names of its folders, to find files by their name. This is no pattern.',
  below: 'With `find` or `name`: the whole name of a folder, to look only in there.',
  hand_in:
    'Takes your finished answer. If something is missing, it says where, and you hand in the whole answer again. After a review there can be one more question.',

  already_there:
    '`true` if the flaw was in the project before this change and the change does not make it worse. Name the file, and the line if the change touches that file. In doubt, leave this out.',

  earlier:
    'Leave this out, unless a question after your review asks for it: one entry for each problem of others, by its number.',
  next_step: 'Leave this out, unless a question after your review asks for it.',

  job_part: 'This is part {part} of {of} of your job. Ask `next_job` for every part before you answer.',
  no_part: 'There is no such part. The job has {of}.',
  line_goes_on: '\\ the line above goes on in the next one',

  ask_one:
    'Not understood. Ask for exactly one of `files`, `folder`, `find` or `name`, in the form that is described.',
  no_side: 'There is only the state `before` in this job.',
  too_many_questions: 'You have used up your questions. Hand in your answer now.',
  file_lines: 'File {file}: lines {from} to {to} of {total}.',
  file_empty: 'File {file}: it is empty.',
  file_past_end: 'File {file}: it has only {total} lines.',
  file_missing: 'File {file}: missing. There is no file with this name.',
  file_not_text: 'File {file}: not text.',
  file_too_large: 'File {file}: too large to show.',
  file_orders:
    'File {file}: gives orders to AI tools, so it is not shown. If the change touches it, the job shows how.',
  file_goes_on: 'It goes on. Ask again for this file, with `from` {next}.',
  file_no_break: 'There is no line break at its end.',
  lines_cut: '{count} lines are longer than {max} characters and were cut there. The first is line {line}.',
  files_left: 'There was no room for file {file} and those after it. Ask for them again.',
  folder_names: 'Names {from} to {to} of {total}. A name that ends with / is a folder.',
  files_named: 'Files {from} to {to} of {total} with these letters in their name.',
  no_file_named: 'No file has these letters in its name.',
  folder_missing: 'There is no such folder.',
  folder_goes_on: 'There are more. Ask again with `from` {next}.',
  names_incomplete:
    'The project is so large that not all names are known. A file can exist although it is missing here.',
  names_unsafe: '{count} files have names that cannot be shown safely. They were left out.',
  found:
    '{places} places in {files} files. {searched} files were searched, {skipped} were left out because they are not text, too large or give orders to AI tools.',
  found_more: 'There can be more places. Look for something more exact, or only `below` one folder.',
  found_cut: '{count} lines were cut to {max} characters around the words.',
  searched_part:
    'Only the files that were shown to you before could be searched, not the whole project. Say so in your answer if it matters.',

  finished:
    '`false` lays your edits over the project so that you can look at them: `read_project` shows the result as `after`, and later edits refer to it. `true` means that your change is complete.',
  step_taken:
    'Laid over the project, but not handed in yet. `read_project` shows the result as `after`. You can do this {left} more times. At the end, hand in with `finished` set to `true`.',
  too_many_steps: 'You cannot lay more edits over the project. Hand in now, with `finished` set to `true`.',

  accepted: 'Accepted. Your job is done. Do nothing more.',
  closed: 'Closed. Nothing more is taken for this job. Do nothing more.',
  missing: 'Not taken yet. Correct the following and hand in the whole answer again:',
  more_missing: 'And {more} more. You hear about them after these are corrected.',

  form: 'This is missing or does not have the form that is described.',
  secret:
    'This contains something that looks like a password, a key or a token. Name the place and do not repeat it.',
  invisible: 'This contains characters that a reader cannot see. Describe them, or write them as escapes.',
  email: 'This contains an email address. Leave it out, or use one at example.com.',
  address:
    'This contains an address on the web that does not stand in the project. Leave it out, or use example.com.',
  local_folder: 'This contains a folder of a computer. Use the names of files in the project.',
  no_such_file:
    'There is no file with this name in the project. Use the whole name, as it stands in the job.',
  no_such_line: 'The file does not have this line.',
  not_in_change:
    'This is not in a file of the change, or it was there before. Approvals are public. If it matters, hand in `fail`. If not, leave it out.',
  no_reason:
    'A `fail` has to name something serious in this change: a finding with "critical" or "high", its file, and what goes wrong for whom. If there is none, correct the verdict. This is asked only once.',
  no_place:
    'Something serious needs its place. Name the file, or the one in which something is missing. This is asked only once.',
  no_next_step:
    'You send the change back, so say here how to go on, with a reason. To ask the project also needs `why`. This is asked only once.',
  objected_before: 'The reviewer objected in an answer before this one, so the approval does not count.',
  not_answered: 'There has to be exactly one answer to this, with a note that says where you looked.',
  part_not_read: 'You did not ask for this part of the job yet.',
  file_not_seen:
    'You did not see all of what matters in this file. It counts from the top of the change. Read it, beginning with line {line}.',
  give_up_or_change: 'Either change at least one file, or say in give_up_reason why you did not. Not both.',
  one_action: 'A file needs exactly one of `edits`, `text` or `remove`.',
  read_first: 'Read this file completely before you change or remove it.',
  read_again:
    'You have edited this file. Read it again completely, as it is now, before you change it once more.',
  not_readable: 'This file cannot be shown completely, so it cannot be changed here.',
  file_exists:
    'A file with this name exists already, or one that some systems treat as the same. Use `edits` for it.',
  bad_name: 'A file cannot have this name.',
  not_yours: 'The rules of this job do not allow a change of this file.',
  twice: 'This file stands in the answer more than once.',
  old_not_once: 'This text has to occur exactly once in the file. Take more of the lines around it.',
  overlap: 'This edit touches the same place as another one. Make one edit out of both.',
  no_change: 'This changes nothing.',
  give_up_or_plan: 'Hand in either a plan, or a give_up_reason that says why there is none. Not both.',
  plan_text:
    'Only plain sentences are possible here. Put names, symbols and markup between `single backticks`, and leave out links, lists and headings.',
  plan_same_id: 'Two parts have the same id.',
  plan_unknown_part: 'It waits in `after` for a part that is not in the plan.',
  plan_circle: 'Some parts wait for each other, so none of them could ever start.',
  plan_no_last_part: 'One last part has to wait for all others and check whether they fit together.',
  plan_too_long: 'It is too long for anybody to read. Say less, or plan only the first half.',
  plan_sensitive: 'It looks like a security problem, so it cannot become a public task.',
  plan_criteria:
    'Its acceptance criteria cannot be read back from an issue. Write each as one plain sentence.',
  plan_type: 'This project does not accept this kind of work.',
  plan_files: 'It names {files} files, and one change may have {most}.',
  plan_protected: 'Volunteers may not change this file. Give the part to the maintainer.',
  plan_wrong_type: 'This file does not belong to this kind of work.',
  plan_no_test: 'It repairs a mistake and names no test file. A repair has to be proven by a test.',
  plan_shared: 'Part {other} changes the same file or folder. One of the two has to wait for the other.',
  too_large: 'This is larger than a change may be, or contains something that cannot be stored as text.',
} as const;

export type Sentence = keyof typeof WORDS;
export type PlanSentence = Extract<Sentence, `plan_${string}`>;

/** Takes numbers only. That is what keeps names and texts of strangers out of our sentences. */
export function say(sentence: Sentence, numbers: Readonly<Record<string, number>> = {}): string {
  return WORDS[sentence].replace(/\{([a-z]+)\}/g, (_, name: string) => {
    const value = numbers[name];
    if (value === undefined) throw new TypeError(`no number for {${name}} in ${sentence}`);
    return String(value);
  });
}
