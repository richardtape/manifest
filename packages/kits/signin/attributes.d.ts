/** The seven names the bridge covers, and the OID the IdP releases each under. */
export type AttributeName =
  | 'ubcEduCwlPuid'
  | 'mail'
  | 'givenName'
  | 'sn'
  | 'eduPersonAffiliation'
  | 'eduPersonPrincipalName'
  | 'uid'

export declare const OID: Record<AttributeName, string>
/** What the IdP released, under friendly names. A name it did not release is absent. */
export declare function bridge(profile: unknown): Partial<Record<AttributeName, string>>
/** The one identifier UBC guarantees. Throws when the IdP released none. */
export declare function puid(profile: unknown): string
