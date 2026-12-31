/** The account that the fixture's made-up GitHub gives to a device. */
export const fixtureLogin = (deviceId: string): string => `u-${deviceId.slice(4, 20)}`;
/** Its number, which every statement of this device names. */
export const fixtureAccount = (login: string): number => Number.parseInt(login.slice(2, 14), 16);
