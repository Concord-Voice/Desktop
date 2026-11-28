// #326 spec D8 and section 6: who may manage a channel and its overrides.
import { describe, expect, it } from 'vitest';
import {
  canManageChannel,
  canManageChannelPermissions,
  type ChannelManagementInputs,
} from '@/renderer/utils/policy/channelManagement';
import {
  ADMINISTRATOR,
  MANAGE_CHANNELS,
  MANAGE_CHANNEL_PERMISSIONS,
  SEND_MESSAGES,
} from '@/renderer/utils/policy/permissions';

type Case = {
  name: string;
  inputs: ChannelManagementInputs;
  manage: boolean;
  permissions: boolean;
};

const none = 0n;
const cases: Case[] = [
  {
    name: 'server Manage Channels, no capability',
    inputs: { serverPerms: MANAGE_CHANNELS, capability: false },
    manage: true,
    permissions: true,
  },
  {
    name: 'server Manage Channels, capability, channel perms without the bits',
    inputs: { serverPerms: MANAGE_CHANNELS, channelPerms: SEND_MESSAGES, capability: true },
    manage: true,
    permissions: true,
  },
  {
    name: 'Administrator at server scope',
    inputs: { serverPerms: ADMINISTRATOR, capability: false },
    manage: true,
    permissions: true,
  },
  {
    name: 'capability on, channel bit 3',
    inputs: { serverPerms: none, channelPerms: MANAGE_CHANNELS, capability: true },
    manage: true,
    permissions: true,
  },
  {
    name: 'capability on, channel bit 30 only',
    inputs: { serverPerms: none, channelPerms: MANAGE_CHANNEL_PERMISSIONS, capability: true },
    manage: false,
    permissions: true,
  },
  {
    name: 'capability on, channel Administrator',
    inputs: { serverPerms: none, channelPerms: ADMINISTRATOR, capability: true },
    manage: true,
    permissions: true,
  },
  {
    name: 'capability on, channel perms with neither bit',
    inputs: { serverPerms: none, channelPerms: SEND_MESSAGES, capability: true },
    manage: false,
    permissions: false,
  },
  {
    name: 'capability on, channel perms unknown (not fetched)',
    inputs: { serverPerms: none, capability: true },
    manage: false,
    permissions: false,
  },
  {
    name: 'capability off, channel bit 3',
    inputs: { serverPerms: none, channelPerms: MANAGE_CHANNELS, capability: false },
    manage: false,
    permissions: false,
  },
  {
    name: 'capability off, channel bit 30',
    inputs: { serverPerms: none, channelPerms: MANAGE_CHANNEL_PERMISSIONS, capability: false },
    manage: false,
    permissions: false,
  },
  {
    name: 'capability off, channel perms unknown',
    inputs: { serverPerms: none, capability: false },
    manage: false,
    permissions: false,
  },
];

describe('channel management gating', () => {
  it.each(cases)('canManageChannel: $name', ({ inputs, manage }) => {
    expect(canManageChannel(inputs)).toBe(manage);
  });

  it.each(cases)('canManageChannelPermissions: $name', ({ inputs, permissions }) => {
    expect(canManageChannelPermissions(inputs)).toBe(permissions);
  });
});
