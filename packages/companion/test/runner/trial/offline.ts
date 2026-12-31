import { Socket } from 'node:net';

/** Whatever this process does by mistake, it reaches nobody: it can start no connection, not even on this computer. */
export function refuseNetwork(): { tried(): number } {
  let tried = 0;
  Socket.prototype.connect = () => {
    tried++;
    throw new Error('this trial may not connect to anything');
  };
  return { tried: () => tried };
}
