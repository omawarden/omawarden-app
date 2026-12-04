# 0008: Identify a vault scope by id, not by name

**Status**: Accepted
**Date**: 2026-12-02
**Deciders**: (this session)

## Context

The vault scope model has always identified an organization by its display
name. `ScopeOptionView.id` is `org:<name>` (`src/projection.rs`), and
`row_in_scope` / `rowInScope` compare a row's `organization` display string
against the suffix. It works because the app has never had a second source of
organization identity: the rows carry a name, so the name became the key.

Engine 0.20.0 changes that. `org_list` returns organizations and collections
with stable `id`s and fail-closed permission flags, `cipher_share` and
`cipher_collections` take organization and collection ids, and
`cipher_resolve` reports `edit`, `view_password`, `can_delete` and
`can_restore`
per item. Every write path in the new surface speaks ids. A name-keyed scope
cannot call any of them, and two organizations that happen to share a display
name collapse into one sidebar row that silently mixes their items.

Collections make it worse: a collection has no stable display uniqueness either,
and `collection:<id>` has no name-keyed analogue at all. The current projection
never emits a collection scope; the engine now hands one over.

## Decision

A scope's identity is its id. `ScopeOptionView.id` becomes `all`, `personal`,
`org:<organization id>`, or `collection:<collection id>`. The display name stays
in `ScopeOptionView.name` and is the only thing the UI shows. `CipherRowView`
gains `organization_id`, and every scope comparison (`row_in_scope` in Rust,
`rowInScope` in the store) matches on the id.

Names remain display only. The sidebar, the scope picker, and any tooltip read
`name`; nothing keys off it. Where a row has an organization but the app has not
yet loaded `org_list`, the row still carries its `organization_id`, so a scope
selection survives an `org_list` that is still in flight or has failed.

`org_list` is the source of the organization and collection lists; the
per-scope and per-folder counts still come from the row projection, so the
sidebar keeps its live counts. A missing `org_write` capability hides the write
entries but does not change the id scheme: reads use ids too.

## Consequences

- The Trash projection, the favorites path, and the folder-in-scope derivation
  all switch to id matching in the same change. A partial migration would leave
  one surface keyed by name and another by id, which is the collision this ADR
  removes.
- Existing `org:<name>` selections are not persisted anywhere that outlives a
  process, so there is no stored data to migrate; a session that held an
  `org:<name>` scope simply falls back to `all` when the id scheme lands.
- Organization display names can change without changing a scope's identity, so
  a rename no longer looks like a different vault.
- ADR 0008 exists because this is the kind of choice a future reader would
  otherwise "fix" back to names for display convenience. Names are display;
  ids are identity.

## See also

- [0003](0003-daemon-source-bundling-and-trust.md) — an external daemon is a
  supported source, which is why the id must come from `org_list` and not from
  the app's assumptions.
- `docs/specs/engine_surface_spec.md`, Stage D.
- `docs/specs/navigation_sidebar_spec.md` — the testID contract keys vault rows
  by `org:<id>` and collection rows by engine id (`nav-collection-<id>`), not by
  display name.

## Amendment (2026-12-03)

Collections moved out of `VAULTS` (`ScopeOptionView`) into their own conditional
`COLLECTIONS` group below `FOLDERS` in the Navigation Sidebar (and mirrored in
the collapsed `ScopeDropdown`), filtered via a dedicated `collectionId` signal
that is mutually exclusive with folder filtering. `ScopeOptionView.id` therefore
carries only `all`, `personal`, and `org:<organization id>`.

The core decision of this ADR is unchanged: collections remain keyed strictly by
their stable engine id (`nav-collection-<id>` in the sidebar,
`scope-collection-<id>` in `ScopeDropdown`) and never by display name.
