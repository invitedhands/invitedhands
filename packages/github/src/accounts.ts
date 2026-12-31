import { z } from 'zod';
import { numbered, PartErrors, type Query } from './parts.ts';
import { type Account, UpstreamError } from './reader.ts';

export function buildAccountsQuery(logins: string[]): Query {
  const users = numbered(
    'u',
    'String!',
    logins,
    (login) => `user(login: ${login}) { login databaseId createdAt }`,
  );
  return {
    query: `query Accounts(${users.declared.join(', ')}) {
    ${users.fields.join('\n    ')}
  }`,
    variables: users.variables,
  };
}

export const AccountsSchema = z.object({
  data: z.record(
    z.string(),
    z.object({ login: z.string(), databaseId: z.int(), createdAt: z.string() }).nullable(),
  ),
  errors: PartErrors,
});

/** Only "not found" about one name is an answer. Everything else is a gap, and nobody may be left out for that. */
export function toAccounts(
  { data, errors = [] }: z.infer<typeof AccountsSchema>,
  logins: string[],
): Account[] {
  const missing = new Set(errors.map(({ type, path }) => `${type} ${path?.join('.')}`));
  return logins.flatMap((_, index) => {
    const found = data[`u${index}`];
    if (found) return [{ login: found.login, id: found.databaseId, since: found.createdAt }];
    if (!missing.has(`NOT_FOUND u${index}`)) throw new UpstreamError('GitHub returned an incomplete answer');
    return [];
  });
}
