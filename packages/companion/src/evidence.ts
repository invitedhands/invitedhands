import { type EvidenceReport, ONLY_IN_FILE } from '@invitedhands/github';
import type { GateCheck, GateResult } from '@invitedhands/protocol';
import { safe } from './terminal.ts';

export { checkEvidence, type EvidenceReport, type EvidenceTrust, ONLY_IN_FILE } from '@invitedhands/github';

/** Nothing is wrong for certain, so these stop nothing. Somebody should look all the same before they decide. */
export const worthALook = ({
  gate,
  only_in_file,
}: Pick<EvidenceReport, 'gate' | 'only_in_file'>): string[] => [
  ...(gate?.checks ?? [])
    .filter(({ status }) => status === 'note')
    .map(({ detail }) => `Worth a look: ${safe(detail, 600)}`),
  ...only_in_file.map(({ detail }) => `${ONLY_IN_FILE}: ${safe(detail, 600)}`),
];

const MORE_IN_FILE: GateCheck = {
  id: 'more_in_file',
  status: 'note',
  detail:
    'the evidence names something else that is worth a look. The program that made this text is older and does not know it',
};
/** For the text of a pull request. The words of the board do not go out under the name of a volunteer. */
export const gateForText = ({
  gate,
  only_in_file,
}: {
  gate: GateResult;
  only_in_file: readonly GateCheck[];
}): GateResult => (only_in_file.length === 0 ? gate : { ...gate, checks: [...gate.checks, MORE_IN_FILE] });
