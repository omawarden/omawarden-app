# Engine Surface

## Problem Statement

The app pins engine `f6ad2b9`, which is release 0.20.0 plus the stable
device-identifier fix. That engine already carries a set of capabilities the GUI
never grew: Card and Identity authoring, Login TOTP-seed and per-URI match-rule
editing, Folder CRUD, Attachment V2 upload and delete, Organization and
Collection reads with fail-closed permissions, Organization writes (create,
edit, delete, share, collection assignment), and personal vault export/import.

The gap is not the engine. It is a bridge that predates the capabilities and a
UI that predates the bridge. `CipherMutationInput` is a flat Login/Secure Note
shape and refuses every other type; `build_mutation_payload` answers
"Unsupported cipher type" for a Card create even though the daemon accepts one.
The scope model derives `org:<name>` from a row's display name instead of the
engine's `org:<id>`. Nothing reads `ping.capabilities`, so every new entry point
would rest on the assumption that the answering daemon is the pinned one — while
Settings → Engine lets a user point at any external daemon (ADR 0003).

The engine keeps moving. Every capability the GUI does not consume is a
boundary — `CipherMutationInput`, `ScopeOptionView`, the Trash projection — that
must be reopened later. This spec closes the gap once, in an order where each
stage's shared dependency lands before the stages that need it.

## Solution

Six stages, `A` through `F`.

- **A. Capability detection and nested mutation payload.** The app reads the
  daemon's `protocol_version`, `schema_version` and `capabilities[]` once and
  keeps them as a value, the way `Host` is read once and passed. It is **feature
  detection, not a gate** (#73): the daemon does not enforce capabilities, so
  the app uses them to decide whether to draw an affordance. In the same stage
  `CipherMutationInput` grows the engine's nested `card` / `identity` / `login`
  shapes, a TOTP seed, and per-URI match rules; `CipherEditor` switches field
  sections by type, and Card and Identity enter the Type Picker.
- **B. Folder CRUD.** Create, rename and delete a folder through the bridge.
- **C. Attachment V2 upload and delete.** Upload takes a local path;
  delete removes one attachment.
- **D. Organization and Collection reads.** Real organizations and collections
  from `org_list`; scope identity moves from `org:<name>` to `org:<id>` and
  gains `collection:<id>`; the engine's per-item permission flags reach the
  Inspector and the Trash.
- **E. Organization writes.** Share (personal → organization) and collection
  assignment.
- **F. Export and import.** Four export formats; import with auto-detection and
  a mandatory dry run.

Every stage follows the same shape: **engine action → bridge method → store
signal → component entry point → test**. An affordance whose capability the
daemon does not advertise is hidden, and Settings → Engine says which
capabilities are missing and that the entries are hidden for that reason. The
one exception is a platform gap no daemon can fix — macOS security keys — which
keeps its existing disabled-with-reason treatment.

## User Stories

1. As a user, I want to create a Card with its cardholder name, brand, number,
   expiry month and year, and security code, so that I can keep payment cards in
   the vault instead of a note.
2. As a user, I want to edit an existing Card's fields, so that a reissued card
   does not require deleting and recreating the item.
3. As a user, I want to create an Identity with its name parts, address, company,
   contact details, and identifier fields, so that it survives a server round
   trip without losing a field.
4. As a user, I want to edit an Identity without clearing the fields I did not
   touch, so that a partial edit never destroys stored data.
5. As a user, I want to set a Login's TOTP seed in the editor, so that a new
   login starts producing codes without going back to the CLI.
6. As a user, I want to see a live code after saving a seed, so that I know the
   seed was accepted.
7. As a user, I want to remove a stored seed, so that a login that no longer uses
   TOTP stops showing a code.
8. As a user, I want to choose a match rule per website (Default, Base Domain,
   Host, Starts With, Exact, Regex, Never), so that a login matches only the
   pages it should.
9. As a user, I want an unset match rule to stay unset rather than becoming Base
   Domain, so that saving an item does not silently narrow its matching.
10. As a user, I want to edit every website row on an existing login, so that I
    can fix a URL I mistyped without recreating the item.
11. As a user on a daemon that does not advertise Card/Identity authoring, I want
    those entries hidden, so that I never reach a call the daemon will refuse.
12. As a user on an older daemon, I want Settings → Engine to tell me which
    capabilities are missing, so that I understand why an entry is not there.
13. As a user, I want to create a folder, so that I can file items without the
    CLI.
14. As a user, I want to rename a folder, so that a typo in its name does not
    force me to recreate it.
15. As a user, I want a folder rename to keep the folder's identity, so that the
    items inside do not appear to move on the next sync.
16. As a user, I want deleting a folder to tell me plainly that its items are not
    deleted and become unfiled, so that I do not lose anything by accident.
17. As a user, I want to move an item into a folder from the Inspector Form,
    so that filing an item does not mean recreating it.
18. As a user, I want a folder creation entry only where the new folder can
    appear, so that I am not left with a folder I cannot see.
19. As a user, I want an explicit clear action on a masked secret field, so
    that leaving it untouched and clearing it are distinguishable.
20. As a user, I want to add an attachment by picking a file, so that supporting
    documents live with the item.
21. As a user, I want the attachment list to refresh after an upload, so that I
    can see the file I just added.
22. As a user, I want to delete an attachment after a confirmation, so that a
    wrong upload does not stay forever.
23. As a user, I want a second submit refused while an upload or delete is
    running, so that I cannot queue the same work twice.
24. As a user, I want to see the real organizations and collections my account
    belongs to, so that the sidebar reflects my account instead of item names.
25. As a user, I want to filter by a collection, so that I can reach a subset of
    an organization's items.
26. As a user, I want two organizations that share a display name to stay
    separate, so that their items never mix in one row.
27. As a user, I want a read-only cipher to say it is read-only, so that I know
    why I cannot edit it.
28. As a user, I want a cipher whose passwords are hidden by policy to say so,
    so that an empty password field is not mistaken for a missing one.
29. As a user, I want Delete and Restore offered only when the engine says I may,
    so that a refused action is never presented as available.
30. As a user, I want to share a personal cipher into an organization, with a
    confirmation that says it leaves my personal vault, so that I understand
    where it went.
31. As a user, I want to assign an organization cipher to collections, so that my
    teammates can find it.
32. As a user, I want to export my vault as encrypted JSON with an export
    password, so that I have a portable backup.
33. As a user, I want to export as account-encrypted JSON, so that Bitwarden's
    own tooling can import it.
34. As a user choosing a plaintext export, I want a confirmation that the file
    will contain plaintext secrets, so that I cannot do it by accident.
35. As a user, I want to choose the export destination with the native save
    dialog, so that the file lands where I keep backups.
36. As a user, I want the default filename to be the engine's timestamped one, so
    that repeated exports do not overwrite each other.
37. As a user importing a file, I want a dry-run summary before anything is
    written, so that I can see what would be created and what would be skipped.
38. As a user, I want unsupported items in an import reported instead of silently
    dropped, so that I know what did not come across.
39. As a user on a daemon without export/import, I want the whole area hidden, so
    that I am not offered a feature that will fail.

## Implementation Decisions

### Seams

No new seam is introduced. Six existing traits absorb the work, and `engine::*()`
stays the single mock/real fork.

| Stage | Existing seam | Change |
| --- | --- | --- |
| A — nested payload | `CipherEngine` | wider input: card / identity / totp / per-row match |
| A — capability detection | `DaemonEngine` | one read-once capability value |
| B — folder writes | `VaultEngine` (already owns folder projection) | create / rename / delete |
| C — attachments | `AttachmentsEngine` | upload / delete |
| D — organization reads | `VaultEngine` + `InspectorEngine` | `org_list`; permission flags on the inspector view |
| E — organization writes | `CipherEngine` | share / collection assignment |
| F — export / import | `VaultEngine` | vault-level operations |

`MockState` gains one knob, `daemon_capabilities`, shaped like the existing
`host` field: the full set by default, overridable per test.

### Capability detection (Stage A)

- Capabilities are a value read once and carried, not consulted per call. The
  read is a single `ping`; `real_snapshot()` reuses the cached reply instead of
  sending a second `ping`. Changing the daemon source invalidates the cache,
  because the value belongs to the daemon that answered.
- This is **feature detection**. The engine's daemon does not check
  capabilities for any action — a daemon that lacks one answers
  `{"ok": false, "error": "Unknown action: …"}` (#73). The app therefore uses
  the list to decide whether to draw an affordance, not to build a fail-closed
  gate.
- Detection is by capability string, never by version comparison. Comparing
  versions would reintroduce the pin-as-assumption this effort exists to remove.
- A missing capability hides the entry; Settings → Engine lists the missing
  capabilities and states that the entries are hidden for that reason. A
  platform gap (macOS FIDO2) keeps the disabled-with-reason row, because the
  user cannot fix it by changing daemons.

### Nested mutation payload (Stage A)

- `CipherMutationInput` gains `card`, `identity`, `totp`, per-row match rules,
  and the matching nested sub-objects the engine reads. Login-only flat fields
  stay for compatibility; the nested objects are the engine's shapes, not a
  second schema.
- `build_mutation_payload` stops rejecting non-Login/Secure-Note creates. The
  type is carried as `login`, `note`, `card` or `identity`, and the create nests
  `card` / `identity` the way the engine's drafts read them.
- An update keeps the existing rule for every new field: absent means untouched,
  an empty string clears. A TOTP seed absent from the payload leaves the stored
  seed alone; an explicit removal clears it.
- A match rule of `null` means Default and is written as `null`, never as `0`
  (Base Domain). The UI never writes `0` for "unset".
- Card carries six fields; Identity carries eighteen, including `address3`, so a
  round trip never drops data.
- One form grows a field section per type; it is not one component per type. The
  Type Picker chooses the section set. Identity's eighteen fields sit under
  subheadings inside the existing pane, so no wider surface is introduced.
- A masked field the user does not touch sends nothing; an explicit Clear sends
  an empty string. A field that always renders as dots cannot express that
  difference by itself, which is why Clear is a separate action.
- Re-prompt stays a gate on revealing a stored secret in the Inspector.
  Authoring does not ask for the master password again: the engine does not
  require it for a mutation, and treating "typed by the user" as a reveal would
  double-prompt on every edit.
- SSH-key metadata editing does not join this form; see Out of Scope.
- The TOTP seed and match-rule authoring behaviour is specified by the existing
  tickets #87, #88 and #89 and is not restated here. In particular, the seed's
  reveal is local to the form and does not consult the item's re-prompt gate
  (#88).
- Custom-field authoring is not part of this stage; the engine accepts `fields`
  and `remove_fields`, but the editing shape is still being decided in #76.

### Folder CRUD (Stage B)

- Rename sends the folder's id. It never deletes and recreates, because that
  would change the id and make items look like they moved on the next sync.
- Delete confirms with the folder's name and states that its items are not
  deleted and become unfiled; the engine deletes only the folder.
- Creation lives on the Action Palette and the sidebar's folder section;
  rename and delete are per-folder context actions.
- A folder belongs to the user, not to the active scope. Creation is offered in
  the `all` and `personal` scopes only; in an organization or collection scope
  the entry is hidden, because a folder created there could not appear in that
  scope's list.
- The Inspector Form gains a Folder control listing the user's folders plus "No
  folder". Moving an item is a `cipher_update` carrying `folder_id`; there is no
  separate move action.
- The sidebar's empty-folder hint is unchanged.

### Attachment V2 (Stage C)

- Upload takes a local path chosen with `pick_file`; the engine reads the file,
  so the app never passes bytes. The inspector's attachment area carries the
  entry point and per-row delete.
- Upload and delete share the existing busy state; a second submit is refused.
- No drag-and-drop: the shell has no drop bridge and no existing surface uses
  one.

### Organization and Collection reads (Stage D)

- `org_list` fills the scope list with `id`, `name` and the permission flags
  (`read_only`, `hide_passwords`, `manage`, `writable`). Scope ids become
  `org:<id>` and `collection:<id>`; names are display only. ADR 0008 records
  the decision. The sidebar's testID contract uses the same ids
  (`nav-vault-org:<id>`, `nav-vault-collection:<id>`), as recorded in the
  navigation sidebar spec.
- Rows carry `organization_id`, and every scope comparison matches on it. This
  removes the collision between organizations that share a display name.
- The per-item `edit`, `view_password`, `can_delete` and `can_restore` flags
  reach the inspector view. A cipher with `view_password` false shows a policy
  reason instead of an empty password; Delete and Restore appear only when
  allowed.
- This stage adds the permission gate to the delete and Trash affordances; it
  does not decide the wider delete/Trash question that #79 still owns.

### Organization writes (Stage E)

- Share is a cipher-level context action with a confirmation naming the target
  organization and collection(s) and stating that the cipher leaves the personal
  vault. It does not ask for the master password again; the engine does not
  require it, and many organizations already re-prompt.
- Collection assignment uses replace mode from the UI; delta mode stays
  available to the bridge with no UI yet.
- Both are shown only when the daemon advertises `org_write`.

### Export and import (Stage F)

- All four formats are offered. Plaintext (`json`, `csv`) is labelled unsafe and
  requires an explicit confirmation before the file is written.
  `encrypted_json` requires an export password; `account_encrypted_json` does
  not.
- The destination comes from the native save dialog, defaulting to the engine's
  timestamped filename. The app writes what the engine returns and does not
  change permissions; the engine already writes plaintext files as 0600.
- Export content never enters a log, a toast body, or the diagnostic report.
  Only the item count is surfaced.
- Import always runs a dry run first and shows the cipher count, folders created
  and reused, unsupported items skipped, and warnings. The real import runs only
  after confirmation.

## Testing Decisions

A good test here asserts behaviour at the seam, not the shape of a helper. The
highest available seam is the bridge: a Rust test drives the adapter and asserts
the resulting view; the UI test drives the store against the mock bridge and
asserts what a user can see.

Two layers, both existing:

- **Rust, at the trait seams.** Payload construction asserts the wire shape the
  engine reads: a Card create nests `card`, an Identity create nests `identity`,
  `match: null` and `match: 0` stay distinct, an absent TOTP seed is absent
  while an explicit removal is present, and an update omits untouched fields.
  Folder, attachment and export requests are asserted the same way. Prior art:
  the existing payload tests in the cipher-mutation module.
- **`App.test.tsx`, through the mock bridge.** With `cipher_mutation_v3` absent,
  Card and Identity are not in the Type Picker; with `folder_crud` absent, no
  folder write entry exists; with `vault_export_import` absent, the export area
  is gone. Scope tests assert that two organizations with the same display name
  stay distinct by id, and that a `view_password: false` cipher renders a policy
  reason. Export tests assert that the plaintext confirmation precedes the
  write, that a dry run always precedes a real import, and that export content
  never reaches the log pipeline. Prior art: the existing headless suite.

No third layer is added, and no test drives a real daemon.

## Out of Scope

- Custom-field authoring. The engine accepts `fields` and `remove_fields`, but
  the editing shape is open in #76.
- The wider delete and Trash decision owned by #79. This spec only adds the
  organization permission gate to those affordances.
- Delta-mode collection assignment in the UI (bridge only).
- SSH-key metadata editing. Key material and its metadata keep their current
  path; the Type Picker does not gain an SSH entry.
- Offline mutation queuing.
- Re-encryption, key rotation, and revision history.
- Any engine-side change. The two open upstream requests in `docs/upstream/03`
  and `docs/upstream/04` stay open and unchanged.
- The already-aligned engine changes: host-opener decoupling and SSH peer
  identification are recorded as aligned, not as work.

## Further Notes

The ordering is a dependency order, not a preference. Stage A changes
`CipherMutationInput`, which B and C read; Stage D changes scope identity, which
E needs before a share can name its target; Stage F is independent and carries
the highest blast radius, so it lands when nothing else is in flight.

TOTP seed and match-rule authoring already have their own tickets (#87 as the
prefactor, #88 for the seed, #89 for the rules). This spec depends on them and
deliberately does not restate them, so the two descriptions cannot drift.

Related: #71 (the map this spec is the destination of), #73 (capability
detection as feature detection, not a gate), ADR 0008 (scope identity by id).

### Definition of done

Done means every stage is implemented and merged to `develop`; a half-landed
stage does not satisfy this spec, because the write paths it touches are the same
ones a later stage reads.

The headless suite covers each new capability once, through the mock bridge, on
the shared TSX layer. The per-`Host` split stays where it already is in Rust, so
a capability is not tested twice per host.

A missing capability is asserted by the absence of its affordance, not by a
refusal. The daemon does not enforce capabilities (#73), so the app cannot
produce a refusal to observe; a test that expected one would be testing a state
the system does not have.

`docs/specs/frontend_feature_parity_spec.md` is left alone. Its own §5 already
narrows its claim, and this spec is the successor surface, not an amendment.
