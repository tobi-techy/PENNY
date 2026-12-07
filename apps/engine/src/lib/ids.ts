import { ulid } from 'ulid';

export type IdPrefix =
  | 'usr'
  | 'apr'
  | 'dev'
  | 'bot'
  | 'msg'
  | 'cnv'
  | 'mem'
  | 'led'
  | 'gdc'
  | 'atch'
  | 'agep'
  | 'evt'
  | 'bil'
  | 'cmt'
  | 'cev'
  | 'crd'
  | 'pky'
  | 'rmd'
  | 'loop'
  | 'pct'
  | 'fnd';

export function newId<P extends IdPrefix>(prefix: P): `${P}_${string}` {
  return `${prefix}_${ulid()}`;
}
