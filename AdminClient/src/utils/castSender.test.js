import CastSender from './castSender';

describe('CastSender.sendMetadata', () => {
  const makeSender = (sendMessage) => {
    const sender = new CastSender({ namespace: 'ns', sendRetries: 2, sendRetryDelayMs: 500 });
    sender.context = { getCurrentSession: () => ({ sendMessage }) };
    return sender;
  };
  const tick = async () => {
    jest.advanceTimersByTime(500);
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };

  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  test('retries a failed send until it succeeds', async () => {
    const send = jest.fn().mockRejectedValueOnce(new Error('not ready')).mockResolvedValue();
    makeSender(send).sendMetadata({ coverImage: 'a', tracks: [] });
    await tick();
    await tick();
    await tick();
    expect(send).toHaveBeenCalledTimes(2);
    expect(console.warn).not.toHaveBeenCalled();
  });

  test('gives up with one warning after the allowed retries', async () => {
    const send = jest.fn().mockRejectedValue(new Error('not ready'));
    makeSender(send).sendMetadata({ coverImage: 'a', tracks: [] });
    for (let i = 0; i < 6; i++) await tick();
    expect(send).toHaveBeenCalledTimes(3);
    expect(console.warn).toHaveBeenCalledTimes(1);
  });

  test('drops a retry once newer metadata has been sent', async () => {
    const send = jest.fn().mockRejectedValueOnce(new Error('not ready')).mockResolvedValue();
    const sender = makeSender(send);
    sender.sendMetadata({ coverImage: 'old', tracks: [] });
    sender.sendMetadata({ coverImage: 'new', tracks: [] });
    for (let i = 0; i < 4; i++) await tick();
    expect(send.mock.calls.map(([, metadata]) => metadata.coverImage)).toEqual(['old', 'new']);
  });
});
