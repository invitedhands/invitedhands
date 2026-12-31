import type { RecordPlace } from '@invitedhands/github';
import { PRODUCT } from '@invitedhands/protocol';
import type { BoardKeys } from '@invitedhands/protocol/record';

/**
 * The public record that this program follows. When this is off, nothing of it is read, kept, said or shown. It waits for
 * the security review.
 */
export const RECORD_ON: boolean = false;

/**
 * Both are filled in on the day of the start, when our board has its key and `BOARD_RECORD_REPOSITORY` names the project. When
 * the board gets a new key, the old one stays in the list with the last line that it signed as `last`, and the new one
 * comes after it. The newest one is also in `PRODUCT.board_keys`.
 */
const REPOSITORY: string | null = null;
export const KEYS: BoardKeys = [];

export const ourRecord = (): RecordPlace | null =>
  RECORD_ON && PRODUCT.board !== null && REPOSITORY !== null && KEYS.length > 0
    ? { board: PRODUCT.board, repository: REPOSITORY, keys: KEYS }
    : null;
