# Sign-in

[Back to the overview](../README.md)

## Accounts in Mindframe

People join by invitation from **Workspace settings, Members**. With `SMTP_URL` set, invitations and password resets go out by email. Without it, an administrator gets a link to pass on. An administrator can also allow open sign-up in **Workspace settings**.

## Keycloak

1. In your realm, create a client with type *OpenID Connect*. Turn on *Client authentication* and keep *Standard flow*.
2. Set *Valid redirect URIs* to `https://notes.example.com/auth/oidc/callback` and *Valid post logout redirect URIs* to `https://notes.example.com/login`.
3. Copy the secret from the *Credentials* tab, and add to `.env`:

   ```sh
   OIDC_ISSUER=https://keycloak.example.com/realms/your-realm
   OIDC_CLIENT_ID=mindframe
   OIDC_CLIENT_SECRET=...
   OIDC_NAME=Keycloak
   ```

The issuer address has to work both from the browser and from inside the container.

Who gets in:

| Setting | Effect |
|---|---|
| `OIDC_AUTO_PROVISION=false` | Only people with an invitation can join |
| `OIDC_ALLOWED_DOMAINS=example.com` | Only verified addresses at these domains can join without an invitation |
| `OIDC_ROLE_CLAIM=groups` with `OIDC_REQUIRED_VALUES=staff` | Only members of the group can sign in |
| `OIDC_ROLE_CLAIM=groups` with `OIDC_ADMIN_VALUES=mindframe-admins` | The group decides who is an administrator, checked at every sign-in |
| `PASSWORD_LOGIN=false` | Single sign-on is the only way in |

For groups, add a *Group Membership* mapper to the client's dedicated scope, with the claim name `groups` and *Full group path* turned off. Realm roles work too: `OIDC_ROLE_CLAIM=realm_access.roles`, with *Add to ID token* or *Add to userinfo* turned on for that mapper.

If somebody already has a Mindframe account with the same email address, the two are joined only when Keycloak marks the address as **verified**. Otherwise they sign in with their password and choose **Connect** in their settings. This keeps anyone from taking over an account by typing its address into Keycloak.

Other OpenID Connect providers work the same way with their own issuer address.
