---
"@velajs/vela": minor
"@velajs/tenant": minor
"@velajs/better-auth": minor
---

Select a tenant from a route parameter and admit it with the principal's roles in that tenant.

`pathTenant(name, { resolve })` selects the tenant from a path segment such as `:workspace` and can map it to the canonical id, for example by slug; an unresolved value is denied like a tenant the principal may not enter. Selectors may now be asynchronous and receive the matched route.

`TenantModule` takes `deniedStatus: 404` to answer unknown tenants, non-members and conflicting selections with the same `Not Found` response, and `identityTenantConflict: 'selector'` to let the selected tenant win over the tenant the identity is bound to (such as Better Auth's active organization). Admission still checks membership of the selected tenant and rebinds the request identity to it. The defaults, `403` and rejecting the conflict, are unchanged.

`authorize` may return `{ roles }` instead of `true`. The roles appear on the tenant snapshot and replace the request identity's roles, so role and permission guards decide by the role in the admitted tenant. Core's `setTrustedContextTenant` and `setTrustedRequestTenant` accept `{ rebind, roles }` for this; without them an admission cannot replace a bound tenant or change roles, as before.

`betterAuthOrganizations({ auth, issuer, roles })` supplies `lookup`, `authorize` and `organizationIdBySlug` from the Better Auth organization plugin through Better Auth's own database adapter, admitting members with their organization roles.
