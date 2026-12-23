import { act } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen, userEvent } from '../../../test-utils';
import ServerSettingsNotice from '@/renderer/components/ui/ServerSettingsNotice';
import {
  ServerCapabilitiesSchema,
  useClientConfigStore,
} from '@/renderer/stores/ui/clientConfigStore';

const GIB = 1_073_741_824;

function connect(...customizedSettings: { setting: string; value: number; default: number }[]) {
  act(() =>
    useClientConfigStore.getState().setServerCapabilities(
      ServerCapabilitiesSchema.parse({
        auth: { oauthProviders: [] },
        features: {},
        ...(customizedSettings.length > 0 ? { customizedSettings } : {}),
      })
    )
  );
}
const upload = (value: number) => ({ setting: 'attachmentMaxBytes', value, default: GIB });
const lowered = 'This server sets its own file size limit: 50 MB per file. The default is 1 GB.';

describe('ServerSettingsNotice', () => {
  beforeEach(() => {
    localStorage.clear();
    useClientConfigStore.getState().resetForRuntimeServer();
  });

  it('stays an empty live region on a server that uses the defaults', () => {
    render(<ServerSettingsNotice />);
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    connect();
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    connect({ setting: 'somethingNewer', value: 1, default: 2 });
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('names the limit and the default, and stays dismissed until the value changes', async () => {
    const view = render(<ServerSettingsNotice />);
    connect(upload(52_428_800));
    expect(screen.getByRole('status')).toHaveTextContent(lowered);

    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.getByRole('status')).toBeEmptyDOMElement();

    view.unmount();
    render(<ServerSettingsNotice />);
    expect(screen.getByRole('status')).toBeEmptyDOMElement();

    // One byte more reads the same, but it is a new value.
    connect(upload(52_428_801));
    expect(screen.getByRole('status')).toHaveTextContent(lowered);
    connect(upload(2 * GIB));
    expect(screen.getByRole('status')).toHaveTextContent('2 GB per file. The default is 1 GB.');

    act(() => useClientConfigStore.getState().resetForRuntimeServer());
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('moves focus past the notice when it is dismissed', async () => {
    connect(upload(52_428_800));
    render(
      <>
        <ServerSettingsNotice />
        <button type="button">Next</button>
      </>
    );
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.getByRole('button', { name: 'Next' })).toHaveFocus();
  });
});
