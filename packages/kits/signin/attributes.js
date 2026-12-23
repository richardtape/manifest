// The attribute bridge: from what the IdP releases to the names an app declares.
//
// UBC's IdP names attributes by OID, and so does the platform's own, in every environment. Passport's
// profile may hold a name either way, depending on the library's version and on which attributes it
// knows. So everything that reads one goes through here, and never through the profile directly.
export const OID = {
  ubcEduCwlPuid: 'urn:oid:1.3.6.1.4.1.60.6.1.6',
  mail: 'urn:oid:0.9.2342.19200300.100.1.3',
  givenName: 'urn:oid:2.5.4.42',
  sn: 'urn:oid:2.5.4.4',
  eduPersonAffiliation: 'urn:oid:1.3.6.1.4.1.5923.1.1.1.1',
  eduPersonPrincipalName: 'urn:oid:1.3.6.1.4.1.5923.1.1.1.6',
  uid: 'urn:oid:0.9.2342.19200300.100.1.1',
}

/** First value only: SAML attributes are multi-valued and apps want a scalar. */
function first(value) {
  if (value === undefined || value === null) return undefined
  return Array.isArray(value) ? value[0] : value
}

/**
 * A passport-ubcshib profile -> a flat object keyed by FRIENDLY name.
 *
 * The OID is read first and the friendly name second, so an app that declares any of the seven gets
 * its value under the name it declared, whatever the library made of it.
 *
 * A name the IdP did not release is absent, rather than there and undefined, so
 * `Object.keys(bridge(profile))` is exactly what was released. An app that declares an attribute it is
 * not given can see that.
 */
export function bridge(profile) {
  const attributes = profile?.attributes ?? profile ?? {}
  const out = {}
  for (const [friendly, oid] of Object.entries(OID)) {
    const value = first(attributes[oid]) ?? first(attributes[friendly])
    if (value !== undefined) out[friendly] = value
  }
  return out
}

/**
 * Who somebody is. `ubcEduCwlPuid` is the only stable identifier UBC guarantees: a CWL login name can
 * be changed, and an email address can be given to somebody else later. So it is what an app keys its
 * own records on.
 *
 * Throws rather than answering undefined: an app that stored records under `undefined` would have
 * mixed people's data together by the time anybody noticed.
 */
export function puid(profile) {
  const value = bridge(profile).ubcEduCwlPuid
  if (!value) {
    throw new Error(
      'the IdP released no ubcEduCwlPuid: auth.attributes in manifest.yaml must include it. ' +
        'An attribute that is not declared there is never sent.',
    )
  }
  return value
}
