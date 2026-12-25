// Admin › People: everyone with a staff account. Add a person (they get a one-time temporary password),
// change their name, role or property, help them sign in, or switch the account off. All audited.
import { useMemo, useState } from "react";
import { Copy, KeyRound, LogOut, Pencil, Plus, Power, Search, ShieldOff, UserPlus, X } from "lucide-react";
import { errText, get, post } from "../../api/client";
import type { AdminUser, Role } from "../../api/types";
import { useToast } from "../../components/toast";
import { AsyncButton, Button, Card, Input, KeyBox, Label, LoadError, Loading, Select, StatusPill } from "../../components/ui";
import { useAsync } from "../../hooks";
import { ago, cx, initials } from "../../lib/format";
import { usePortal } from "./context";

interface UsersResponse { users: AdminUser[]; properties: { id: string; name: string }[]; roles: Role[]; superAdmin?: boolean }

const ROLE_LABEL: Record<string, string> = { admin: "Admin", manager: "Manager", frontdesk: "Front desk", housekeeping: "Housekeeping", technician: "Technician" };
const ROLE_HINT: Record<string, string> = {
  admin: "Super admin (All properties) oversees the whole system; a property admin runs one property fully. Needs two-step sign-in.",
  manager: "Runs one property. Needs two-step sign-in.",
  frontdesk: "Bookings, check-in and out, guest codes.",
  housekeeping: "Cleans rooms and facilities, reports problems.",
  technician: "Repairs and maintenance. Needs two-step sign-in.",
};

/** "Super admin" (no property, oversees everything) or "Property admin" (one property). */
export const roleName = (role: string, propertyId: string | null) => role === "admin" ? (propertyId ? "Property admin" : "Super admin") : ROLE_LABEL[role] || role;

/** Property picker. For an admin, the first choice is "All properties", which makes a super admin. */
function PropertyPick({ id, role, value, onChange, properties, canPickAll }: {
  id: string; role: Role; value: string; onChange: (v: string) => void; properties: { id: string; name: string }[]; canPickAll: boolean;
}) {
  return (
    <Select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
      {role === "admin" && canPickAll && <option value="">All properties (super admin)</option>}
      {properties.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
    </Select>
  );
}

type Secret = { title: string; userId: string; password: string };

export function PeoplePanel() {
  const { me } = usePortal();
  const toast = useToast();
  const r = useAsync(() => get<UsersResponse>("/v1/admin/users"), []);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [secret, setSecret] = useState<Secret | null>(null);
  const [q, setQ] = useState("");
  const [roleFilter, setRoleFilter] = useState("");

  const users = r.data?.users;
  const shown = useMemo(() => (users || []).filter((u) =>
    (!roleFilter || u.role === roleFilter) && (!q || `${u.name} ${u.id} ${u.propertyName || ""}`.toLowerCase().includes(q.toLowerCase()))), [users, q, roleFilter]);

  if (!r.data) return r.error != null ? <LoadError error={r.error} title="Could not load people" /> : <Loading />;
  const { properties, roles } = r.data;
  const sup = !!r.data.superAdmin;

  const act = async (fn: () => Promise<unknown>, done: string) => {
    try { await fn(); await r.reload(); toast(done); } catch (x) { toast(errText(x), true); }
  };

  return (
    <Card className="people mb-4 p-0">
      <div className="flex flex-wrap items-center gap-3 border-b border-edge/10 p-5">
        <div className="mr-auto">
          <h2 className="flex items-center gap-2 text-base font-semibold"><UserPlus className="size-4 text-gold" />People</h2>
          <p className="text-sm text-mute">{users!.filter((u) => !u.disabled).length} active · {users!.filter((u) => u.disabled).length} switched off{!sup && properties[0] ? ` · ${properties[0].name} only` : ""}</p>
        </div>
        <div className="relative w-full sm:w-56">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-mute" />
          <Input data-search className="pl-9" placeholder="Find a person…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find a person" />
        </div>
        <Select className="w-full sm:w-44" value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)} aria-label="Filter by role">
          <option value="">All roles</option>
          {roles.map((x) => <option key={x} value={x}>{ROLE_LABEL[x] || x}</option>)}
        </Select>
        <Button variant="gold" onClick={() => { setAdding((a) => !a); setSecret(null); }} aria-expanded={adding}><Plus className="size-4" />Add person</Button>
      </div>

      {secret && <SecretBox secret={secret} onClose={() => setSecret(null)} />}

      {adding && (
        <AddForm
          roles={roles}
          properties={properties}
          sup={sup}
          onCancel={() => setAdding(false)}
          onCreated={(u, pw) => { setAdding(false); setSecret({ title: `Account created for ${u.name}`, userId: u.id, password: pw }); r.reload(); }}
        />
      )}

      {shown.length === 0 && (
        <div className="people-empty px-5 py-10 text-center text-mute">
          {users!.length === 0 ? <>No staff here yet. Use <b className="text-fg">Add person</b> to give your manager, front desk and housekeeping their sign-in.</> : "Nobody matches that search."}
        </div>
      )}
      <div className="divide-y divide-edge/[0.06]">
        {shown.map((u) => (
          <div key={u.id} className={cx("person-row px-5 py-3.5", u.disabled && "opacity-60")} data-user={u.id}>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <span className="grid size-9 shrink-0 place-items-center rounded-full bg-aqua/15 text-[12px] font-bold text-aqua ring-1 ring-aqua/25">{initials(u.name)}</span>
              <div className="min-w-0 flex-1 xs:min-w-[180px]">
                <b className="block text-[14px]">{u.name}{u.id === me.id && <span className="ml-1.5 text-xs font-normal text-mute">(you)</span>}</b>
                <span className="font-mono text-xs text-mute">{u.id}</span>
              </div>
              <div className="w-full text-[13px] xs:w-36">
                <b className="block">{roleName(u.role, u.propertyId)}</b>
                <span className="text-xs text-mute">{u.propertyName || (u.role === "admin" ? "All properties" : "—")}</span>
              </div>
              <div className="flex w-full flex-wrap gap-1.5 sm:w-56">
                {u.disabled ? <StatusPill tone="red">Switched off</StatusPill> : <StatusPill tone="green">Active</StatusPill>}
                {u.mustChangePassword && !u.disabled && (u.tempPasswordExpired ? <StatusPill tone="red">Temporary password expired</StatusPill> : <StatusPill tone="amber">New password due</StatusPill>)}
                {u.locked && <StatusPill tone="red">Locked</StatusPill>}
                {u.mfa && <StatusPill tone="aqua">2-step</StatusPill>}
              </div>
              <div className="w-full text-xs text-mute sm:w-28">{u.lastSignIn ? "Signed in " + ago(u.lastSignIn) : "Never signed in"}</div>
              <div className="ml-auto flex flex-wrap gap-1.5">
                <Button variant="subtle" size="sm" onClick={() => setEditing(editing === u.id ? null : u.id)} aria-label={`Edit ${u.name}`}><Pencil className="size-3.5" />Edit</Button>
                {!u.disabled && (
                  <AsyncButton variant="subtle" size="sm" onClick={async () => {
                    try { const res = await post<{ temporaryPassword: string }>(`/v1/admin/users/${u.id}/reset-password`); setSecret({ title: `New temporary password for ${u.name}`, userId: u.id, password: res.temporaryPassword }); r.reload(); }
                    catch (x) { toast(errText(x), true); }
                  }}><KeyRound className="size-3.5" />Password</AsyncButton>
                )}
                {u.mfa && !u.disabled && (
                  <AsyncButton variant="subtle" size="sm" onClick={() => act(() => post(`/v1/admin/users/${u.id}/reset-mfa`), `${u.name} will set up two-step sign-in again`)}><ShieldOff className="size-3.5" />2-step</AsyncButton>
                )}
                {u.id !== me.id && !u.disabled && (
                  <AsyncButton variant="subtle" size="sm" className="signout-person" onClick={async () => { if (window.confirm(`Sign ${u.name} out on every device now? They can sign in again with their password.`)) await act(() => post(`/v1/admin/users/${u.id}/signout`), `${u.name} is signed out everywhere`); }}><LogOut className="size-3.5" />Sign out</AsyncButton>
                )}
                {u.id !== me.id && (u.disabled
                  ? <AsyncButton variant="ghost" size="sm" onClick={() => act(() => post(`/v1/admin/users/${u.id}/enable`), `${u.name} can sign in again`)}><Power className="size-3.5" />Switch on</AsyncButton>
                  : <AsyncButton variant="danger" size="sm" onClick={async () => { if (window.confirm(`Switch off ${u.name}? They are signed out at once and cannot sign in until switched on again. Their history stays.`)) await act(() => post(`/v1/admin/users/${u.id}/disable`), `${u.name} is switched off`); }}><Power className="size-3.5" />Switch off</AsyncButton>)}
              </div>
            </div>
            {editing === u.id && (
              <EditForm user={u} self={u.id === me.id} sup={sup} roles={roles} properties={properties} onDone={() => { setEditing(null); r.reload(); }} onCancel={() => setEditing(null)} />
            )}
          </div>
        ))}
        {!shown.length && <p className="px-5 py-6 text-sm text-mute">Nobody matches.</p>}
      </div>
    </Card>
  );
}

function SecretBox({ secret, onClose }: { secret: Secret; onClose: () => void }) {
  const toast = useToast();
  const copy = async () => {
    try { await navigator.clipboard.writeText(`User ID: ${secret.userId}\nTemporary password: ${secret.password}`); toast("Copied"); }
    catch { toast("Copy is blocked here; write it down instead", true); }
  };
  return (
    <div className="secret-box m-5 rounded-2xl border border-gold/40 bg-gold/[0.08] p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <b>{secret.title}</b>
          <p className="text-[13px] text-mute">Give these to the person in private. The password is shown only now and works for a few days; they choose their own at first sign-in.</p>
        </div>
        <Button variant="subtle" size="sm" onClick={onClose} aria-label="Close"><X className="size-4" /></Button>
      </div>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <div><Label>User ID</Label><KeyBox>{secret.userId}</KeyBox></div>
        <div><Label>Temporary password</Label><KeyBox className="temp-password">{secret.password}</KeyBox></div>
      </div>
      <Button variant="ghost" size="sm" className="mt-3" onClick={copy}><Copy className="size-3.5" />Copy both</Button>
    </div>
  );
}

function AddForm({ roles, properties, sup, onCreated, onCancel }: {
  roles: Role[]; sup: boolean; properties: { id: string; name: string }[]; onCreated: (u: AdminUser, password: string) => void; onCancel: () => void;
}) {
  const toast = useToast();
  const [name, setName] = useState("");
  const [propertyId, setPropertyId] = useState(properties[0]?.id || "");
  const [role, setRoleRaw] = useState<Role>("housekeeping");
  const setRole = (r: Role) => { setRoleRaw(r); if (r !== "admin" && !propertyId) setPropertyId(properties[0]?.id || ""); };
  const [phone, setPhone] = useState("");
  const [userId, setUserId] = useState("");
  const suggested = "u_" + (name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 30) || "name");
  return (
    <form className="add-person m-5 rounded-2xl border border-edge/10 bg-abyss/30 p-4" onSubmit={(e) => e.preventDefault()}>
      <b className="block">Add a person</b>
      <div className="mt-2 grid gap-x-4 sm:grid-cols-2 lg:grid-cols-4">
        <div><Label htmlFor="np-name">Full name</Label><Input id="np-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Mary Wanjiku" autoFocus /></div>
        <div>
          <Label htmlFor="np-role">Role</Label>
          <Select id="np-role" value={role} onChange={(e) => setRole(e.target.value as Role)}>
            {roles.map((x) => <option key={x} value={x}>{ROLE_LABEL[x] || x}</option>)}
          </Select>
        </div>
        <div>
          <Label htmlFor="np-prop">Property</Label>
          <PropertyPick id="np-prop" role={role} value={propertyId} onChange={setPropertyId} properties={properties} canPickAll={sup} />
        </div>
        <div><Label htmlFor="np-phone">Phone for job alerts (optional)</Label><Input id="np-phone" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="0712 345 678" /></div>
        <div><Label htmlFor="np-id">User ID (optional)</Label><Input id="np-id" value={userId} onChange={(e) => setUserId(e.target.value)} placeholder={suggested} /></div>
      </div>
      <p className="mt-2 text-xs text-mute">{ROLE_HINT[role]} What this role may do is set under Roles &amp; access.</p>
      <div className="mt-3 flex gap-2">
        <AsyncButton disabled={name.trim().length < 2} onClick={async () => {
          try {
            const res = await post<{ user: AdminUser; temporaryPassword: string }>("/v1/admin/users", {
              name: name.trim(), role, ...(propertyId ? { propertyId } : {}), ...(phone.trim() ? { phone: phone.trim() } : {}), ...(userId.trim() ? { userId: userId.trim() } : {}),
            });
            onCreated(res.user, res.temporaryPassword);
          } catch (x) { toast(errText(x), true); }
        }}><UserPlus className="size-4" />Create account</AsyncButton>
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

function EditForm({ user, self, sup, roles, properties, onDone, onCancel }: {
  user: AdminUser; self: boolean; sup: boolean; roles: Role[]; properties: { id: string; name: string }[]; onDone: () => void; onCancel: () => void;
}) {
  const toast = useToast();
  const [name, setName] = useState(user.name);
  const [propertyId, setPropertyId] = useState(user.propertyId || (user.role === "admin" ? "" : properties[0]?.id || ""));
  const [role, setRoleRaw] = useState<Role>(user.role);
  const setRole = (r: Role) => { setRoleRaw(r); if (r !== "admin" && !propertyId) setPropertyId(properties[0]?.id || ""); };
  const [phone, setPhone] = useState("");
  return (
    <div className="edit-person mt-3 grid gap-x-4 rounded-xl border border-edge/10 bg-abyss/30 p-4 sm:grid-cols-2 lg:grid-cols-5">
      <div><Label htmlFor={`ed-name-${user.id}`}>Name</Label><Input id={`ed-name-${user.id}`} value={name} onChange={(e) => setName(e.target.value)} /></div>
      <div>
        <Label htmlFor={`ed-role-${user.id}`}>Role</Label>
        <Select id={`ed-role-${user.id}`} value={role} disabled={self} onChange={(e) => setRole(e.target.value as Role)}>
          {[...new Set([...roles, user.role])].map((x) => <option key={x} value={x}>{ROLE_LABEL[x] || x}</option>)}
        </Select>
      </div>
      <div>
        <Label htmlFor={`ed-prop-${user.id}`}>Property</Label>
        <PropertyPick id={`ed-prop-${user.id}`} role={role} value={propertyId} onChange={setPropertyId} properties={properties} canPickAll={sup && !self} />
      </div>
      <div><Label htmlFor={`ed-phone-${user.id}`}>New phone (optional)</Label><Input id={`ed-phone-${user.id}`} inputMode="tel" placeholder={user.phone || "0712 345 678"} value={phone} onChange={(e) => setPhone(e.target.value)} /></div>
      <div className="flex items-end gap-2 pt-2">
        <AsyncButton onClick={async () => {
          try {
            await post(`/v1/admin/users/${user.id}`, { name: name.trim(), ...(!self ? { role, propertyId: propertyId || null } : {}), ...(phone.trim() ? { phone: phone.trim() } : {}) });
            toast(`${name.trim()} updated`); onDone();
          } catch (x) { toast(errText(x), true); }
        }}>Save</AsyncButton>
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
      {self && <p className="text-xs text-mute sm:col-span-2 lg:col-span-5">You cannot change your own role; another admin can.</p>}
      {role !== user.role && <p className="text-xs text-amber sm:col-span-2 lg:col-span-5">The new role applies at once, on their next tap.</p>}
    </div>
  );
}
