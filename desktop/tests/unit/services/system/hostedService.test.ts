import { isHostedService } from '@/renderer/services/system/hostedService';
import { bootConnection } from '@/renderer/services/system/bootConnection';
import { getApiBase } from '@/renderer/services/system/runtimeServerBase';
import type * as RuntimeServerBaseModule from '@/renderer/services/system/runtimeServerBase';
import { API_BASE } from '@/renderer/config';
import { useClientConfigStore } from '@/renderer/stores/ui/clientConfigStore';

vi.mock('@/renderer/services/system/bootConnection', () => ({
  bootConnection: vi.fn(() => ({ mode: 'legacy' })),
}));
vi.mock('@/renderer/services/system/runtimeServerBase', async (importOriginal) => ({
  ...(await importOriginal<typeof RuntimeServerBaseModule>()),
  getApiBase: vi.fn(),
}));

const connection = (serviceId: string) =>
  ({ mode: 'connection', identity: { serviceId } }) as ReturnType<typeof bootConnection>;

describe('isHostedService', () => {
  beforeEach(() => {
    vi.mocked(getApiBase).mockReturnValue(API_BASE);
    useClientConfigStore.setState({ serviceDescriptor: null });
  });

  it('follows the connection identity when there is one', () => {
    vi.mocked(bootConnection).mockReturnValue(connection('saas'));
    expect(isHostedService()).toBe(true);
    vi.mocked(bootConnection).mockReturnValue(connection('selfhost-abc'));
    expect(isHostedService()).toBe(false);
  });

  it('treats an unavailable identity as not hosted', () => {
    vi.mocked(bootConnection).mockReturnValue({ mode: 'unavailable' });
    expect(isHostedService()).toBe(false);
  });

  it('on a legacy shell needs the default server and no self-hosted descriptor', () => {
    vi.mocked(bootConnection).mockReturnValue({ mode: 'legacy' });
    expect(isHostedService()).toBe(true);

    vi.mocked(getApiBase).mockReturnValue('https://chat.example.test');
    expect(isHostedService()).toBe(false);

    vi.mocked(getApiBase).mockReturnValue(API_BASE);
    useClientConfigStore.setState({
      serviceDescriptor: { service: { instanceType: 'self-hosted' }, capabilities: {} } as never,
    });
    expect(isHostedService()).toBe(false);
  });
});
