---
name: ubc-manifest-signin
description: Use when an app has people sign in with CWL, or has any page or action that is only for the people who run it.
---

Installed, and set up in `server.js`: `signin.mount(app)`, before every route, gives `/login`, `/auth/logout`, sessions
and form reading, and refuses changes sent from another site.

**Owners** are in `config/staff.json` under `puids`. **Helpers** are added by email, there under `emails` or by an owner
while the app runs. A helper gets in at their next sign-in, then is known by PUID, not email.

**When somebody leaves, call `helpers.remove(email)`**: they stay out, even if `emails` names them, until
`helpers.add(email)`. If only taken out of `emails`, they are out once that version runs, but the same
person is back if listed again; somebody an owner added stays until removed.

| Call | Answers |
|---|---|
| `signin.person(req)` | `{ puid, email, name }`, or `null` if signed out |
| `await signin.roleOf(req)` | `'owner'`, `'helper'` or `null` |
| `signin.requireStaff` | owners and helpers pass |
| `signin.requireOwner` | owners pass |
| `signin.helpers` | `list()`, `add(email)`, `remove(email)` |

Others: a signed-out person's page goes to `/login` and back, the rest get 401 or 403.

```js
app.get('/items', signin.requireStaff, (req, res, next) =>
  db().collection('items').find().toArray().then((all) => res.json(all), next),
)

app.post('/helpers', signin.requireOwner, (req, res, next) =>
  signin.helpers.add(req.body.email).then(() => res.redirect('/helpers'), next),
)
```

Store a person's records under `puid`. `email` and `name` are empty unless `auth.attributes` asks for `mail`, `givenName` and
`sn`; `ubcEduCwlPuid` is always needed; helpers need `mail`.

**Never**
- write another staff check, or keep a role in a session, a page or a variable: ask each time;
- compare emails to decide who somebody is;
- add sign-in routes, or set `auth.logout` in `manifest.yaml`;
- only hide a button: guard its route too.
