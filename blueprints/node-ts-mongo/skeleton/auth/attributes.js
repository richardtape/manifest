// What the IdP released about a person, under friendly names: `bridge(profile)` answers those it
// released of `ubcEduCwlPuid`, `mail`, `givenName`, `sn`, `eduPersonAffiliation`,
// `eduPersonPrincipalName` and `uid`; `puid(profile)` answers the one stable identifier, or throws.
//
// The code is in the installed package `ubc-manifest-signin`. This file only gives the older names
// for it. Change nothing here.
export { OID, bridge, puid } from 'ubc-manifest-signin/attributes.js'
