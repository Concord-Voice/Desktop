// credential:* channels (contract v51): the realm of a server address, and what this device
// remembers about its accounts. The address always comes from the sender's own connection;
// the renderer's API base is only cross-checked against it.
import { dialog, type BaseWindow, type MessageBoxOptions } from 'electron';
import type {
  AccountRecall,
  AccountRememberResult,
  RealmClaimResult,
} from '../../shared/credentialMemory';
import {
  isMemoryDamaged,
  isNameList,
  isPublicKeyText,
  recallAccount,
  rememberAccount,
  resetAccountMemory,
} from '../accountMemory';
import { decideRealm, isRealm, storeRealm, type RealmQuestion } from '../credentialRealms';
import { tryAcquireModal } from '../modalMutex';
import { isObject } from '../strictJsonFile';
import { openerRefusal } from './connection';
import { crossCheckApiBase, type ConnectionSender } from './connectionSender';
import { registerIpc } from './registry';

export interface CredentialIpcDeps {
  window(): BaseWindow | null;
  /**
   * Every address the app keeps a connection for, Hosted and signed-out ones included. Null
   * when the list cannot be read.
   */
  savedOrigins(): readonly string[] | null;
}

const no = <R extends string>(reason: R): { status: 'rejected'; reason: R } => ({
  status: 'rejected',
  reason,
});

/** `undefined` passes `crossCheckApiBase`, so the base is required here. */
const ownsBase = (sender: ConnectionSender, apiBase: unknown): boolean =>
  typeof apiBase === 'string' && crossCheckApiBase(sender, apiBase);

const list = (origins: readonly string[]): string =>
  origins.length > 5
    ? [...origins.slice(0, 5), `and ${origins.length - 5} more`].join('\n')
    : origins.join('\n');

export function realmDialog(
  origin: string,
  realm: string,
  question: RealmQuestion
): Pick<MessageBoxOptions, 'message' | 'detail'> {
  switch (question.kind) {
    case 'changed':
      return {
        message: `${origin} has a new identity`,
        detail:
          `Identity on this device: ${question.known}\nIdentity it sends now: ${realm}\n\n` +
          'This happens when the server was installed again. It also happens when another server answers at this address. Continue only if you know that the server was replaced.' +
          (question.others.length > 0
            ? `\n\nThis device knows the new identity from:\n${list(question.others)}\nAnother server can copy an identity to get your sign-in.`
            : ''),
      };
    case 'elsewhere':
      return {
        message: `Is ${origin} the same server as one you already use?`,
        detail:
          `It has the identity that this device knows from:\n${list(question.others)}\n\n` +
          'This is normal when one server has two addresses. Another server can also copy this identity to get your sign-in. Continue only if both addresses belong to the same server.',
      };
    case 'unproven':
      return {
        message: `Sign in to ${origin}?`,
        detail:
          (question.others.length > 0
            ? `This device does not know the identity of these servers yet:\n${list(question.others)}\n\n`
            : 'The list of servers or of their identities on this device was damaged.\n\n') +
          `So the app cannot tell whether ${origin} uses the identity of another server. Continue only if you trust this address.`,
      };
  }
}

/** One question in the shared modal slot. The first button is the safe one. */
async function ask(
  deps: CredentialIpcDeps,
  text: Pick<MessageBoxOptions, 'message' | 'detail'>,
  buttons: [safe: string, go: string]
): Promise<boolean | 'busy'> {
  const release = tryAcquireModal('credential');
  if (release === null) return 'busy';
  try {
    const options: MessageBoxOptions = {
      ...text,
      type: 'warning',
      title: 'Concord Voice',
      buttons,
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    };
    const win = deps.window();
    const answer = win
      ? await dialog.showMessageBox(win, options)
      : await dialog.showMessageBox(options);
    return answer.response === 1;
  } catch {
    return false;
  } finally {
    release();
  }
}

let claimInFlight = false;

async function claimRealm(
  sender: ConnectionSender,
  realm: string,
  deps: CredentialIpcDeps
): Promise<RealmClaimResult> {
  const { origin } = sender.service;
  const decision = decideRealm(origin, realm, deps.savedOrigins());
  if (decision.status === 'known') return { status: 'ok' };
  if (decision.status === 'unreadable' || decision.status === 'failed') return no(decision.status);
  if (decision.status === 'ask') {
    const answer = await ask(deps, realmDialog(origin, realm, decision.question), [
      'Do not continue',
      'Continue',
    ]);
    if (answer === 'busy') return no('busy');
    // The document that asked may be gone, or behind another connection.
    const refusal = openerRefusal(sender);
    if (refusal !== null) return no(refusal);
    if (!answer) return no('declined');
  }
  return storeRealm(origin, realm) ? { status: 'ok' } : no('failed');
}

export function registerCredentialIpc(deps: CredentialIpcDeps): void {
  registerIpc(
    'credential:claimRealm',
    'app-global-mutate',
    async (sender, _event, realm: unknown, apiBase: unknown): Promise<RealmClaimResult> => {
      if (!isRealm(realm)) return no('invalid-args');
      if (!ownsBase(sender, apiBase)) return no('wrong-owner');
      // One claim at a time: the entry a second one stores could answer the open question.
      if (claimInFlight) return no('busy');
      claimInFlight = true;
      try {
        return await claimRealm(sender, realm, deps);
      } finally {
        claimInFlight = false;
      }
    },
    { refusal: (reason) => Promise.resolve(no(reason)) }
  );

  // Connection-bound: a restored session behind another one also stores its key.
  registerIpc(
    'credential:recallAccount',
    'connection-bound',
    (sender, _event, names: unknown, apiBase: unknown): AccountRecall => {
      if (!isNameList(names)) return no('invalid-args');
      if (!ownsBase(sender, apiBase)) return no('wrong-owner');
      return recallAccount(sender.service.origin, names);
    },
    { refusal: (reason) => no(reason) }
  );

  registerIpc(
    'credential:rememberAccount',
    'connection-bound',
    (sender, _event, request: unknown, apiBase: unknown): AccountRememberResult => {
      if (
        !isObject(request) ||
        !isNameList(request.names) ||
        !isPublicKeyText(request.publicKey) ||
        typeof request.split !== 'boolean'
      ) {
        return no('invalid-args');
      }
      if (!ownsBase(sender, apiBase)) return no('wrong-owner');
      const { names, publicKey, split } = request;
      const refusal = rememberAccount(sender.service.origin, names, publicKey, split);
      return refusal === null ? { status: 'ok' } : no(refusal);
    },
    { refusal: (reason) => no(reason) }
  );

  registerIpc(
    'credential:confirmNewAccount',
    'app-global-mutate',
    async (sender, _event, apiBase: unknown): Promise<boolean> => {
      if (!ownsBase(sender, apiBase)) return false;
      const answer = await ask(
        deps,
        {
          message: 'Is this a different account?',
          detail:
            'This device knows the encryption key of another account. Continue only if you are signing in to a different account. If this is the account you used here before, stop: the server may have replaced its key.',
        },
        ['Do not continue', 'It is different']
      );
      return answer === true && openerRefusal(sender) === null;
    },
    { refusal: () => Promise.resolve(false) }
  );

  registerIpc(
    'credential:resetAccountMemory',
    'app-global-mutate',
    async (sender): Promise<boolean> => {
      if (!isMemoryDamaged()) return false;
      const answer = await ask(
        deps,
        {
          message: 'Reset what this device remembers about your accounts?',
          detail:
            'The file with this information is damaged. After a reset you can sign in to every account again. Until you do, this device cannot notice a server that asks for an older, weaker sign-in or that replaced your account key. Reset it only if you trust the servers you sign in to.',
        },
        ['Do not reset', 'Reset']
      );
      if (answer !== true || openerRefusal(sender) !== null || !isMemoryDamaged()) return false;
      return resetAccountMemory();
    },
    { refusal: () => Promise.resolve(false) }
  );
}
