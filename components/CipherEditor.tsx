import { effect, keymap, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import type { CipherMutationInput, LoginUriInput } from "omawarden-app/native";
import * as store from "../store/appStore";
import {
  markCipherFieldFocus,
  registerCipherField,
  setCipherPasswordField,
} from "../store/cipherFormFocus";
import { tint } from "../theme/palette";
import { inputStyle } from "./AuthView";
import { ActionButton, actionID, Panel, SectionTitle, SmallButton } from "./ui";

export const URI_MATCH_RULES: ReadonlyArray<{ value: number | null; label: string }> = [
  { value: null, label: "Default" },
  { value: 0, label: "Base Domain" },
  { value: 1, label: "Host" },
  { value: 2, label: "Starts With" },
  { value: 3, label: "Exact" },
  { value: 4, label: "Regex" },
  { value: 5, label: "Never" },
];

function matchRuleLabel(rule: number | null | undefined): string {
  const found = URI_MATCH_RULES.find((entry) => entry.value === (rule ?? null));
  return found ? found.label : `Rule ${rule}`;
}

function draftType(draft: CipherMutationInput | null): string {
  return (draft?.cipherType ?? "login").toLowerCase();
}

function isLoginDraft(draft: CipherMutationInput | null): boolean {
  return draftType(draft) === "login";
}

function isCardDraft(draft: CipherMutationInput | null): boolean {
  return draftType(draft) === "card";
}

function isIdentityDraft(draft: CipherMutationInput | null): boolean {
  return draftType(draft) === "identity";
}

function cardText(
  draft: CipherMutationInput | null,
  key: "cardholderName" | "brand" | "number" | "expMonth" | "expYear" | "code",
): string {
  const v = draft?.card?.[key];
  return typeof v === "string" ? v : "";
}

function identityText(draft: CipherMutationInput | null, key: string): string {
  const id = draft?.identity as Record<string, unknown> | null | undefined;
  const v = id?.[key];
  return typeof v === "string" ? v : "";
}

function textOf(draft: CipherMutationInput | null, key: keyof CipherMutationInput): string {
  const value = draft?.[key];
  return typeof value === "string" ? value : "";
}

function uriList(draft: CipherMutationInput | null): LoginUriInput[] {
  const uris = draft?.uris;
  return Array.isArray(uris) ? uris : [];
}

/**
 * The Inspector's form view: creating and editing a Login or a Secure Note in
 * place, where the item's details would be.
 *
 * It replaces the old centred form dialog so the list and the search stay in
 * view; the pane alternates between the item, the empty state, and this form.
 */
export function CipherEditor() {
  const palette = store.palette;
  const draft = store.cipherForm;
  const editing = () => store.cipherFormId() !== null;
  const login = () => isLoginDraft(draft());
  const card = () => isCardDraft(draft());
  const identity = () => isIdentityDraft(draft());
  const busy = () => store.isSubmitting();
  const canRemoveTotp = () =>
    editing() && store.cipherFormHasStoredTotp() && !store.cipherFormTotpRemoved();
  const outcome = store.cipherFormOutcome;
  const openRuleRow = signal<number | null>(null);
  const uriRows = () => uriList(draft());

  // The form's buttons in the order they read, top to bottom. The platform
  // reports the controls in the order it mounted them, which is breadth first
  // and would put Cancel and Create before the Generate… button above them;
  // Tab follows this list instead.
  effect(() => {
    if (draft() === null) {
      openRuleRow.set(null);
      return;
    }
    const ids: string[] = [];
    if (login()) {
      ids.push(actionID("inspector-form-generate"));
      ids.push(actionID("inspector-form-totp-reveal"));
      if (canRemoveTotp()) {
        ids.push(actionID("inspector-form-totp-remove"));
      }
      ids.push(actionID("inspector-form-uri-add"));
      for (let index = 0; index < uriList(draft()).length; index += 1) {
        ids.push(actionID(`inspector-form-uri-match-${index}`));
        ids.push(actionID(`inspector-form-uri-remove-${index}`));
      }
    } else if (card() && editing()) {
      ids.push(actionID("inspector-form-card-number-clear"));
      ids.push(actionID("inspector-form-card-code-clear"));
    }
    if (store.cipherFormDiscardConfirm()) {
      ids.push(actionID("inspector-form-keep"), actionID("inspector-form-discard"));
    }
    ids.push(actionID("inspector-form-cancel"), actionID("inspector-form-submit"));
    store.setCipherFormActionRing(ids);
    return () => store.setCipherFormActionRing([]);
  });

  return (
    <View testID="inspector-form" style={{ flex: 1, minHeight: 0, overflow: "hidden" }}>
      <Scroll testID="inspector-form-scroll" style={{ flex: 1, minHeight: 0 }} contentStyle={{ padding: 12 }}>
        <View style={{ gap: 12 }}>
          <View style={{ gap: 2 }}>
            <Text
              testID="inspector-form-title"
              style={{
                color: palette().popups.text,
                fontSize: store.type()["2xl"],
                fontWeight: "bold",
              }}
            >
              {editing()
                ? "Edit Item"
                : login()
                  ? "New Login"
                  : card()
                    ? "New Card"
                    : identity()
                      ? "New Identity"
                      : "New Secure Note"}
            </Text>
            <Text style={{ color: palette().muted, fontSize: store.type().base }}>
              {editing()
                ? "Update the fields you want to change."
                : login()
                  ? "Create a login."
                  : card()
                    ? "Create a payment card."
                    : identity()
                      ? "Create an identity profile."
                      : "Create a secure note."}
            </Text>
          </View>

          <Panel testID="inspector-form-fields">
            <SectionTitle hint="The name is what the vault list shows.">Details</SectionTitle>
            <FormInput
              label="Name"
              fieldKey="name"
              testID="inspector-form-name"
              value={textOf(draft(), "name")}
              autoFocus
              readOnly={busy()}
              onChange={(value) => store.updateCipherDraft({ name: value })}
              hint="Required."
            />
            <If when={login()}>
              <FormInput
                label="Username"
                fieldKey="username"
                testID="inspector-form-username"
                value={textOf(draft(), "username")}
                readOnly={busy()}
                onChange={(value) => store.updateCipherDraft({ username: value })}
              />
              <View style={{ gap: 4 }}>
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                  }}
                >
                  <Text style={{ color: palette().muted, fontSize: store.type().base }}>Password</Text>
                  <SmallButton
                    label="Generate…"
                    testID="inspector-form-generate"
                    disabled={busy()}
                    onPress={store.openGeneratorFill}
                  />
                </View>
                <Input
                  testID="inspector-form-password"
                  ref={(ref) => {
                    setCipherPasswordField(ref);
                    registerCipherField("password", ref);
                  }}
                  onFocus={() => markCipherFieldFocus("password", true)}
                  onBlur={() => markCipherFieldFocus("password", false)}
                  value={textOf(draft(), "password")}
                  masked
                  readonly={busy()}
                  autoCapitalize="none"
                  autoCorrect={false}
                  onChange={({ value }) => store.updateCipherDraft({ password: value })}
                  style={inputStyle()}
                />
                <Text style={{ color: palette().muted, fontSize: store.type().xs }}>
                  Generate opens the password generator; press Enter there to fill this field.
                </Text>
              </View>
              <View style={{ gap: 4 }}>
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                  }}
                >
                  <Text style={{ color: palette().muted, fontSize: store.type().base }}>TOTP Seed</Text>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <SmallButton
                      label={store.cipherFormTotpRevealed() ? "Hide" : "Reveal"}
                      testID="inspector-form-totp-reveal"
                      disabled={busy()}
                      onPress={store.toggleCipherFormTotpReveal}
                    />
                    <If when={canRemoveTotp()}>
                      <SmallButton
                        label="Remove"
                        testID="inspector-form-totp-remove"
                        disabled={busy()}
                        onPress={store.removeCipherFormTotp}
                      />
                    </If>
                  </View>
                </View>
                <Input
                  testID="inspector-form-totp"
                  ref={(ref) => registerCipherField("totp", ref)}
                  onFocus={() => markCipherFieldFocus("totp", true)}
                  onBlur={() => markCipherFieldFocus("totp", false)}
                  value={textOf(draft(), "totp")}
                  masked={!store.cipherFormTotpRevealed()}
                  readonly={busy()}
                  autoCapitalize="none"
                  autoCorrect={false}
                  onChange={({ value }) => store.updateCipherTotp(value)}
                  style={inputStyle()}
                />
                <If when={editing() && store.cipherFormHasStoredTotp()}>
                  <Text
                    testID="inspector-form-totp-hint"
                    style={{ color: palette().muted, fontSize: store.type().xs }}
                  >
                    {store.cipherFormTotpRemoved()
                      ? "Stored seed will be removed on save. Type a new seed to keep one instead."
                      : "A TOTP seed is stored. Leave blank to keep it."}
                  </Text>
                </If>
              </View>
              <View style={{ gap: 6 }}>
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                  }}
                >
                  <Text style={{ color: palette().muted, fontSize: store.type().base }}>Websites</Text>
                  <SmallButton
                    label="Add URL"
                    testID="inspector-form-uri-add"
                    disabled={busy()}
                    onPress={() => {
                      store.updateCipherDraft({
                        uris: [...uriList(draft()), { uri: "", matchRule: null }],
                      });
                    }}
                  />
                </View>
                <Each of={uriRows()} key="index">
                  {(row, index) => (
                    <View style={{ gap: 4 }}>
                      <View style={{ flexDirection: "row", gap: 6, alignItems: "center" }}>
                        <Input
                          testID={`inspector-form-uri-${index()}`}
                          ref={(ref) => registerCipherField(`uri-${index()}`, ref)}
                          onFocus={() => markCipherFieldFocus(`uri-${index()}`, true)}
                          onBlur={() => markCipherFieldFocus(`uri-${index()}`, false)}
                          value={row().uri}
                          readonly={busy()}
                          autoCapitalize="none"
                          autoCorrect={false}
                          onChange={({ value }) => {
                            const list = uriList(draft()).map((entry) => ({ ...entry }));
                            list[index()] = {
                              uri: value,
                              matchRule: list[index()]?.matchRule ?? null,
                            };
                            store.updateCipherDraft({ uris: list });
                          }}
                          style={{ ...inputStyle(), flex: 1 }}
                        />
                        <SmallButton
                          label={matchRuleLabel(row().matchRule)}
                          testID={`inspector-form-uri-match-${index()}`}
                          disabled={busy()}
                          onPress={() => {
                            openRuleRow.set(openRuleRow() === index() ? null : index());
                          }}
                        />
                        <SmallButton
                          label="Remove"
                          testID={`inspector-form-uri-remove-${index()}`}
                          disabled={busy()}
                          onPress={() => {
                            const list = uriList(draft()).filter((_, i) => i !== index());
                            openRuleRow.set(null);
                            store.updateCipherDraft({ uris: list });
                          }}
                        />
                      </View>
                      <If when={openRuleRow() === index()}>
                        <View
                          testID={`inspector-form-uri-match-menu-${index()}`}
                          style={{
                            flexDirection: "row",
                            flexWrap: "wrap",
                            gap: 4,
                            paddingVertical: 4,
                          }}
                        >
                          {URI_MATCH_RULES.map((opt) => (
                            <SmallButton
                              label={opt.label}
                              testID={`inspector-form-uri-match-${index()}-option-${opt.value ?? "default"}`}
                              disabled={busy()}
                              onPress={() => {
                                const list = uriList(draft()).map((entry) => ({ ...entry }));
                                list[index()] = {
                                  uri: list[index()]?.uri ?? "",
                                  matchRule: opt.value,
                                };
                                store.updateCipherDraft({ uris: list });
                                openRuleRow.set(null);
                              }}
                            />
                          ))}
                        </View>
                      </If>
                    </View>
                  )}
                </Each>
                <Text style={{ color: palette().muted, fontSize: store.type().xs }}>
                  Each URL becomes a login URI with its chosen match rule.
                </Text>
              </View>
            </If>
            <If when={card()}>
              <View testID="inspector-form-card-section" style={{ gap: 8 }}>
                <FormInput
                  label="Cardholder Name"
                  fieldKey="card-cardholder"
                  testID="inspector-form-card-cardholder"
                  value={cardText(draft(), "cardholderName")}
                  readOnly={busy()}
                  onChange={(value) => store.updateCardField("cardholderName", value)}
                />
                <FormInput
                  label="Brand"
                  fieldKey="card-brand"
                  testID="inspector-form-card-brand"
                  value={cardText(draft(), "brand")}
                  readOnly={busy()}
                  onChange={(value) => store.updateCardField("brand", value)}
                />
                <View style={{ gap: 4 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <Text style={{ color: palette().muted, fontSize: store.type().base }}>Card Number</Text>
                    <If when={editing()}>
                      <SmallButton
                        label={store.cipherFormClearedSecrets().includes("card.number") ? "Cleared" : "Clear"}
                        testID="inspector-form-card-number-clear"
                        disabled={busy()}
                        onPress={() => store.clearCipherSecret("card.number")}
                      />
                    </If>
                  </View>
                  <Input
                    testID="inspector-form-card-number"
                    ref={(ref) => registerCipherField("card-number", ref)}
                    onFocus={() => markCipherFieldFocus("card-number", true)}
                    onBlur={() => markCipherFieldFocus("card-number", false)}
                    value={cardText(draft(), "number")}
                    masked
                    readonly={busy()}
                    autoCapitalize="none"
                    autoCorrect={false}
                    onChange={({ value }) => store.updateCardField("number", value)}
                    style={inputStyle()}
                  />
                </View>
                <FormInput
                  label="Expiration Month"
                  fieldKey="card-exp-month"
                  testID="inspector-form-card-exp-month"
                  value={cardText(draft(), "expMonth")}
                  readOnly={busy()}
                  onChange={(value) => store.updateCardField("expMonth", value)}
                />
                <FormInput
                  label="Expiration Year"
                  fieldKey="card-exp-year"
                  testID="inspector-form-card-exp-year"
                  value={cardText(draft(), "expYear")}
                  readOnly={busy()}
                  onChange={(value) => store.updateCardField("expYear", value)}
                />
                <View style={{ gap: 4 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <Text style={{ color: palette().muted, fontSize: store.type().base }}>Security Code</Text>
                    <If when={editing()}>
                      <SmallButton
                        label={store.cipherFormClearedSecrets().includes("card.code") ? "Cleared" : "Clear"}
                        testID="inspector-form-card-code-clear"
                        disabled={busy()}
                        onPress={() => store.clearCipherSecret("card.code")}
                      />
                    </If>
                  </View>
                  <Input
                    testID="inspector-form-card-code"
                    ref={(ref) => registerCipherField("card-code", ref)}
                    onFocus={() => markCipherFieldFocus("card-code", true)}
                    onBlur={() => markCipherFieldFocus("card-code", false)}
                    value={cardText(draft(), "code")}
                    masked
                    readonly={busy()}
                    autoCapitalize="none"
                    autoCorrect={false}
                    onChange={({ value }) => store.updateCardField("code", value)}
                    style={inputStyle()}
                  />
                </View>
              </View>
            </If>
            <If when={identity()}>
              <View testID="inspector-form-identity-section" style={{ gap: 10 }}>
                <SectionTitle>Name</SectionTitle>
                <FormInput label="Title" fieldKey="id-title" testID="inspector-form-identity-title" value={identityText(draft(), "title")} readOnly={busy()} onChange={(v) => store.updateIdentityField("title", v)} />
                <FormInput label="First Name" fieldKey="id-first" testID="inspector-form-identity-first-name" value={identityText(draft(), "firstName")} readOnly={busy()} onChange={(v) => store.updateIdentityField("firstName", v)} />
                <FormInput label="Middle Name" fieldKey="id-middle" testID="inspector-form-identity-middle-name" value={identityText(draft(), "middleName")} readOnly={busy()} onChange={(v) => store.updateIdentityField("middleName", v)} />
                <FormInput label="Last Name" fieldKey="id-last" testID="inspector-form-identity-last-name" value={identityText(draft(), "lastName")} readOnly={busy()} onChange={(v) => store.updateIdentityField("lastName", v)} />
                <SectionTitle>Work & Contact</SectionTitle>
                <FormInput label="Company" fieldKey="id-company" testID="inspector-form-identity-company" value={identityText(draft(), "company")} readOnly={busy()} onChange={(v) => store.updateIdentityField("company", v)} />
                <FormInput label="Username" fieldKey="id-username" testID="inspector-form-identity-username" value={identityText(draft(), "username")} readOnly={busy()} onChange={(v) => store.updateIdentityField("username", v)} />
                <FormInput label="Email" fieldKey="id-email" testID="inspector-form-identity-email" value={identityText(draft(), "email")} readOnly={busy()} onChange={(v) => store.updateIdentityField("email", v)} />
                <FormInput label="Phone" fieldKey="id-phone" testID="inspector-form-identity-phone" value={identityText(draft(), "phone")} readOnly={busy()} onChange={(v) => store.updateIdentityField("phone", v)} />
                <SectionTitle>Identifiers</SectionTitle>
                <FormInput label="SSN" fieldKey="id-ssn" testID="inspector-form-identity-ssn" value={identityText(draft(), "ssn")} readOnly={busy()} onChange={(v) => store.updateIdentityField("ssn", v)} />
                <FormInput label="Passport Number" fieldKey="id-passport" testID="inspector-form-identity-passport" value={identityText(draft(), "passportNumber")} readOnly={busy()} onChange={(v) => store.updateIdentityField("passportNumber", v)} />
                <FormInput label="License Number" fieldKey="id-license" testID="inspector-form-identity-license" value={identityText(draft(), "licenseNumber")} readOnly={busy()} onChange={(v) => store.updateIdentityField("licenseNumber", v)} />
                <SectionTitle>Address</SectionTitle>
                <FormInput label="Address 1" fieldKey="id-addr1" testID="inspector-form-identity-address1" value={identityText(draft(), "address1")} readOnly={busy()} onChange={(v) => store.updateIdentityField("address1", v)} />
                <FormInput label="Address 2" fieldKey="id-addr2" testID="inspector-form-identity-address2" value={identityText(draft(), "address2")} readOnly={busy()} onChange={(v) => store.updateIdentityField("address2", v)} />
                <FormInput label="Address 3" fieldKey="id-addr3" testID="inspector-form-identity-address3" value={identityText(draft(), "address3")} readOnly={busy()} onChange={(v) => store.updateIdentityField("address3", v)} />
                <FormInput label="City" fieldKey="id-city" testID="inspector-form-identity-city" value={identityText(draft(), "city")} readOnly={busy()} onChange={(v) => store.updateIdentityField("city", v)} />
                <FormInput label="State" fieldKey="id-state" testID="inspector-form-identity-state" value={identityText(draft(), "state")} readOnly={busy()} onChange={(v) => store.updateIdentityField("state", v)} />
                <FormInput label="Postal Code" fieldKey="id-postal" testID="inspector-form-identity-postal-code" value={identityText(draft(), "postalCode")} readOnly={busy()} onChange={(v) => store.updateIdentityField("postalCode", v)} />
                <FormInput label="Country" fieldKey="id-country" testID="inspector-form-identity-country" value={identityText(draft(), "country")} readOnly={busy()} onChange={(v) => store.updateIdentityField("country", v)} />
              </View>
            </If>
            <View style={{ gap: 6 }}>
              <Text style={{ color: palette().muted, fontSize: store.type().base }}>Folder</Text>
              <View
                testID="inspector-form-folder-picker"
                style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}
              >
                <SmallButton
                  label={!draft()?.folderId ? "● No folder" : "No folder"}
                  testID="inspector-form-folder-none"
                  disabled={busy()}
                  onPress={() => store.updateCipherDraft({ folderId: "" })}
                />
                <Each of={store.folderOptions()} key="index">
                  {(folder) => (
                    <SmallButton
                      label={
                        draft()?.folderId === folder().id
                          ? `● ${folder().name}`
                          : folder().name
                      }
                      testID={`inspector-form-folder-${folder().id}`}
                      disabled={busy()}
                      onPress={() => store.updateCipherDraft({ folderId: folder().id })}
                    />
                  )}
                </Each>
              </View>
            </View>
            <View style={{ gap: 4 }}>
              <Text style={{ color: palette().muted, fontSize: store.type().base }}>Notes</Text>
              <Input
                testID="inspector-form-notes"
                ref={(ref) => registerCipherField("notes", ref)}
                onFocus={() => markCipherFieldFocus("notes", true)}
                onBlur={() => markCipherFieldFocus("notes", false)}
                value={textOf(draft(), "notes")}
                multiline
                readonly={busy()}
                autoCapitalize="none"
                autoCorrect={false}
                onChange={({ value }) => store.updateCipherDraft({ notes: value })}
                style={{ ...inputStyle(), minHeight: 110 }}
              />
            </View>

            <If
              when={
                store.hasDaemonCapability("cipher_mutation_v3") ||
                store.hasDaemonCapability("cipher_mutation_v2")
              }
            >
              <View testID="inspector-form-custom-fields" style={{ gap: 8 }}>
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    flexWrap: "wrap",
                  }}
                >
                  <Text
                    style={{
                      color: palette().muted,
                      fontSize: store.type().xs,
                      fontWeight: 600,
                    }}
                  >
                    Custom Fields
                  </Text>
                  <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
                    <ActionButton
                      label="+ Text"
                      testID="inspector-form-add-field-text"
                      disabled={busy()}
                      onPress={() => store.addCipherCustomField("text")}
                    />
                    <ActionButton
                      label="+ Hidden"
                      testID="inspector-form-add-field-hidden"
                      disabled={busy()}
                      onPress={() => store.addCipherCustomField("hidden")}
                    />
                    <ActionButton
                      label="+ Boolean"
                      testID="inspector-form-add-field-boolean"
                      disabled={busy()}
                      onPress={() => store.addCipherCustomField("boolean")}
                    />
                  </View>
                </View>

                <Each of={store.cipherFormCustomFields()} key={(f) => f.id}>
                  {(field, index) => (
                    <View
                      testID={`inspector-form-field-row-${index()}`}
                      style={{
                        gap: 6,
                        padding: 8,
                        borderRadius: 6,
                        borderWidth: 1,
                        borderColor: palette().popups.border,
                      }}
                    >
                      <If when={field().kind === "linked"}>
                        <View
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 8,
                          }}
                        >
                          <View style={{ flex: 1, minWidth: 0 }}>
                            <Text
                              style={{
                                color: palette().popups.text,
                                fontSize: store.type().base,
                                fontWeight: 500,
                              }}
                            >
                              {field().name}
                            </Text>
                            <Text
                              testID={`inspector-form-field-linked-${index()}`}
                              style={{
                                color: palette().muted,
                                fontSize: store.type().xs,
                              }}
                            >
                              Linked field (read-only)
                            </Text>
                          </View>
                          <ActionButton
                            label="Remove"
                            testID={`inspector-form-field-remove-${index()}`}
                            tone="danger"
                            disabled={busy()}
                            onPress={() => store.removeCipherCustomField(field().id)}
                          />
                        </View>
                      </If>
                      <If when={field().kind !== "linked"}>
                        <View style={{ gap: 6 }}>
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                            <Input
                              testID={`inspector-form-field-name-${index()}`}
                              value={field().name}
                              placeholder="Field name"
                              readonly={busy()}
                              autoCapitalize="none"
                              autoCorrect={false}
                              onChange={({ value }) =>
                                store.updateCipherCustomField(field().id, { name: value })
                              }
                              style={{ ...inputStyle(), flex: 1 }}
                            />
                            <Text
                              style={{
                                color: palette().muted,
                                fontSize: store.type().xs,
                              }}
                            >
                              {field().kind === "hidden"
                                ? "Hidden"
                                : field().kind === "boolean"
                                  ? "Boolean"
                                  : "Text"}
                            </Text>
                            <ActionButton
                              label="Remove"
                              testID={`inspector-form-field-remove-${index()}`}
                              tone="danger"
                              disabled={busy()}
                              onPress={() => store.removeCipherCustomField(field().id)}
                            />
                          </View>

                          <If when={field().kind === "boolean"}>
                            <ActionButton
                              label={field().value === "true" ? "True" : "False"}
                              testID={`inspector-form-field-bool-${index()}`}
                              disabled={busy()}
                              onPress={() =>
                                store.updateCipherCustomField(field().id, {
                                  value: field().value === "true" ? "false" : "true",
                                })
                              }
                            />
                          </If>
                          <If when={field().kind === "hidden"}>
                            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                              <Input
                                testID={`inspector-form-field-value-${index()}`}
                                value={field().value}
                                placeholder={
                                  field().hasStoredHiddenValue
                                    ? "Leave blank to keep stored value"
                                    : "Hidden value"
                                }
                                masked={!field().revealed}
                                readonly={busy()}
                                autoCapitalize="none"
                                autoCorrect={false}
                                onChange={({ value }) =>
                                  store.updateCipherCustomField(field().id, { value })
                                }
                                style={{ ...inputStyle(), flex: 1 }}
                              />
                              <ActionButton
                                label={field().revealed ? "Hide" : "Show"}
                                testID={`inspector-form-field-reveal-${index()}`}
                                disabled={busy()}
                                onPress={() => store.toggleCipherCustomFieldReveal(field().id)}
                              />
                            </View>
                          </If>
                          <If when={field().kind === "text"}>
                            <Input
                              testID={`inspector-form-field-value-${index()}`}
                              value={field().value}
                              placeholder="Field value"
                              readonly={busy()}
                              autoCapitalize="none"
                              autoCorrect={false}
                              onChange={({ value }) =>
                                store.updateCipherCustomField(field().id, { value })
                              }
                              style={inputStyle()}
                            />
                          </If>
                        </View>
                      </If>
                    </View>
                  )}
                </Each>
              </View>
            </If>
          </Panel>

          <If when={outcome() !== null && !outcome()!.ok}>
            <View
              testID="inspector-form-error"
              style={{
                backgroundColor: tint(palette().danger, palette().popups.background, 0.16),
                borderColor: palette().danger,
                borderWidth: 1,
                borderRadius: 8,
                padding: 10,
              }}
            >
              <Text style={{ color: palette().danger, fontSize: store.type().base }}>
                {outcome()?.error ?? "Could not save the item."}
              </Text>
            </View>
          </If>
        </View>
      </Scroll>
      <View
        testID="inspector-form-footer"
        style={{
          flexShrink: 0,
          borderTopWidth: 1,
          borderTopColor: palette().popups.border,
          paddingHorizontal: 12,
          paddingVertical: 10,
          gap: 8,
          backgroundColor: palette().menu.background,
        }}
      >
        <If when={store.cipherFormDiscardConfirm()}>
          <View
            testID="inspector-form-discard-confirm"
            style={{
              backgroundColor: tint(palette().danger, palette().popups.background, 0.16),
              borderColor: palette().danger,
              borderWidth: 1,
              borderRadius: 8,
              padding: 10,
              gap: 8,
            }}
          >
            <Text style={{ color: palette().popups.text, fontSize: store.type().base }}>
              Discard your unsaved changes?
            </Text>
            <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
              <ActionButton
                label="Keep Editing"
                testID="inspector-form-keep"
                onPress={store.keepCipherFormEditing}
              />
              <ActionButton
                label="Discard"
                testID="inspector-form-discard"
                tone="danger"
                onPress={store.confirmCipherFormDiscard}
              />
            </View>
          </View>
        </If>

        <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
          <ActionButton
            label="Cancel"
            testID="inspector-form-cancel"
            disabled={busy()}
            onPress={store.cancelCipherForm}
          />
          <ActionButton
            label={busy() ? "Saving…" : editing() ? "Save Changes" : "Create Item"}
            testID="inspector-form-submit"
            tone="primary"
            disabled={busy()}
            onPress={store.submitCipherFormDraft}
          />
        </View>
        <Text style={{ color: palette().muted, fontSize: store.type().xs }}>
          Tab moves between the fields and the buttons · {keymap.label("mod+s")} saves · Esc cancels
        </Text>
      </View>
    </View>
  );
}

function FormInput(props: {
  label: string;
  /** The field's place in the Inspector Form's Tab ring. */
  fieldKey: string;
  testID: string;
  value: string;
  onChange: (value: string) => void;
  hint?: string;
  autoFocus?: boolean;
  readOnly?: boolean;
}) {
  const palette = store.palette;
  return (
    <View style={{ gap: 4 }}>
      <Text style={{ color: palette().muted, fontSize: store.type().base }}>{props.label}</Text>
      <Input
        testID={props.testID}
        ref={(ref) => registerCipherField(props.fieldKey, ref)}
        onFocus={() => markCipherFieldFocus(props.fieldKey, true)}
        onBlur={() => markCipherFieldFocus(props.fieldKey, false)}
        value={props.value}
        autoFocus={props.autoFocus}
        readonly={props.readOnly}
        autoCapitalize="none"
        autoCorrect={false}
        onChange={({ value }) => props.onChange(value)}
        style={inputStyle()}
      />
      {props.hint ? (
        <Text style={{ color: palette().muted, fontSize: store.type().xs }}>{props.hint}</Text>
      ) : null}
    </View>
  );
}
