// Who oversees what.
//  - Super admin: role "admin" with no property. Oversees every property and alone holds the system-wide
//    powers (audit trail, roles & access, alerts, adding properties, creating other admins).
//  - Property admin: role "admin" tied to one property. Full powers there, nothing anywhere else.
//  - Technicians belong to Maiki OS (no property) and reach a property only while dispatched to a ticket there.
//  - Everyone else works at exactly one property.
const isSuper = (auth) => !!auth && auth.role === "admin" && !auth.propertyId;
const isPropertyAdmin = (auth) => !!auth && auth.role === "admin" && !!auth.propertyId;
/** A Maiki technician dispatched to a ticket at this property (until the job ends). */
const dispatchedHere = (auth, propertyId) => !!auth && auth.role === "technician" && [...require("./userstate").dispatchedTo(auth.sub).values()].includes(propertyId);
const canReach = (auth, propertyId) => !!auth && (isSuper(auth) || (!!propertyId && (auth.propertyId === propertyId || dispatchedHere(auth, propertyId))));
/** May this signed-in person manage that account (edit, switch off, reset password / 2FA)?
 *  A property admin only manages non-admin staff of their own property; admins are managed by a super admin. */
const canManageUser = (auth, target) => !!auth && !!target && (isSuper(auth) || (isPropertyAdmin(auth) && target.role !== "admin" && target.property_id === auth.propertyId));
module.exports = { isSuper, isPropertyAdmin, canReach, canManageUser, dispatchedHere };
