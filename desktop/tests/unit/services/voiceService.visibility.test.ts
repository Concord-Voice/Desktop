import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { voiceService } from '../../../src/renderer/services/voice/voiceService';

/** Reach into the singleton to seed a fake camera consumer + meta and a socket spy. */
function seedCameraConsumer(svc: any, consumerId: string, userId: string) {
  const consumer = {
    id: consumerId,
    kind: 'video' as const,
    _paused: false,
    get paused() {
      return this._paused;
    },
    pause: vi.fn().mockImplementation(function (this: any) {
      this._paused = true;
    }),
    resume: vi.fn().mockImplementation(function (this: any) {
      this._paused = false;
    }),
  };
  svc.consumers.set(consumerId, consumer);
  svc.consumerMeta.set(consumerId, {
    source: 'camera',
    producerUserId: userId,
    producerId: 'p-' + consumerId,
  });
  return consumer;
}

describe('voiceService visibility-pause (#1541)', () => {
  let svc: any;
  let emit: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    svc = voiceService as any;
    svc.consumers.clear();
    svc.consumerMeta.clear();
    svc.pauseCoordinator.reset();
    svc.tileVisibilityByUser.clear();
    svc.remoteVideoPressureByUser?.clear();
    svc.lastPreferredLayerKeyByConsumer?.clear();
    svc.remoteVideoRenderStateByUser?.clear();
    // The room camera-layering gate is pressure-path state like the three maps above;
    // omitting it let an arming test leak `true` into whatever was inserted after it.
    svc.cameraLayeringEnabled = false;
    svc.documentHidden = false;
    svc.consecutiveGreenIntervals = 0;
    (globalThis as any).devicePixelRatio = 1;
    emit = vi.fn();
    svc.socket = { emit };
  });

  it('hiding a tile pauses its camera consumer locally and on the SFU', () => {
    const c = seedCameraConsumer(svc, 'cam-1', 'user-A');
    svc.setRemoteVideoVisibility('user-A', false, 'tile-1');
    expect(c.pause).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith('pause-consumer', { consumerId: 'cam-1' });
  });

  it('re-showing a hidden tile resumes it', () => {
    const c = seedCameraConsumer(svc, 'cam-1', 'user-A');
    svc.setRemoteVideoVisibility('user-A', false, 'tile-1');
    emit.mockClear();
    svc.setRemoteVideoVisibility('user-A', true, 'tile-1');
    expect(c.resume).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith('resume-consumer', { consumerId: 'cam-1' });
  });

  it('stays running while ANY tile is visible (multi-tile per user)', () => {
    const c = seedCameraConsumer(svc, 'cam-1', 'user-A');
    svc.setRemoteVideoVisibility('user-A', true, 'grid'); // visible in grid
    svc.setRemoteVideoVisibility('user-A', false, 'bar'); // hidden in bar
    expect(c.pause).not.toHaveBeenCalled(); // still visible somewhere
    // now hide the grid tile too -> every tile hidden -> pause
    svc.setRemoteVideoVisibility('user-A', false, 'grid');
    expect(c.pause).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith('pause-consumer', { consumerId: 'cam-1' });
  });

  it('removeRemoteVideoTile deregisters a tile without freezing other visible tiles', () => {
    const c = seedCameraConsumer(svc, 'cam-1', 'user-A');
    svc.setRemoteVideoVisibility('user-A', true, 'grid');
    svc.setRemoteVideoVisibility('user-A', false, 'pip'); // a pop-out card, off-screen
    expect(c.pause).not.toHaveBeenCalled();
    // the pop-out card unmounts: deregister (NOT report-hidden) — grid still visible
    svc.removeRemoteVideoTile('user-A', 'pip');
    expect(c.pause).not.toHaveBeenCalled();
    // now the grid tile is the only one, and it is visible -> still running
    expect(svc.tileVisibilityByUser.get('user-A').size).toBe(1);
  });

  it('does NOT pause a consumer before any tile has reported (default visible)', () => {
    const c = seedCameraConsumer(svc, 'cam-1', 'user-A');
    svc.applyInitialVisibilityReason('cam-1', 'user-A'); // no tile reported yet
    expect(c.pause).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalledWith('pause-consumer', { consumerId: 'cam-1' });
  });

  it('a tile reported hidden BEFORE its consumer exists is paused when the consumer is routed', () => {
    svc.setRemoteVideoVisibility('user-A', false, 'tile-1'); // hidden, no consumer yet
    const c = seedCameraConsumer(svc, 'cam-1', 'user-A');
    svc.applyInitialVisibilityReason('cam-1', 'user-A');
    expect(c.pause).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith('pause-consumer', { consumerId: 'cam-1' });
  });

  it('document.hidden pauses all remote video consumers; restore resumes them', () => {
    const c = seedCameraConsumer(svc, 'cam-1', 'user-A');
    svc.handleDocumentVisibilityChange(true);
    expect(c.pause).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith('pause-consumer', { consumerId: 'cam-1' });
    emit.mockClear();
    svc.handleDocumentVisibilityChange(false);
    expect(c.resume).toHaveBeenCalledTimes(1);
  });

  it('visibility never touches audio (audio consumers get no reason)', () => {
    const audio = { id: 'aud-1', kind: 'audio' as const, pause: vi.fn(), resume: vi.fn() };
    svc.consumers.set('aud-1', audio);
    svc.consumerMeta.set('aud-1', { source: 'mic', producerUserId: 'user-A', producerId: 'pa' });
    svc.handleDocumentVisibilityChange(true);
    expect(audio.pause).not.toHaveBeenCalled();
  });

  it('hiding, removing and document changes never pause mic or screen-share audio', () => {
    const seedAudio = (consumerId: string, source: 'mic' | 'screen-audio') => {
      const audio = { id: consumerId, kind: 'audio' as const, pause: vi.fn(), resume: vi.fn() };
      svc.consumers.set(consumerId, audio);
      svc.consumerMeta.set(consumerId, {
        source,
        producerUserId: 'user-A',
        producerId: 'p-' + consumerId,
      });
      return audio;
    };
    const audios = [seedAudio('aud-1', 'mic'), seedAudio('share-aud-1', 'screen-audio')];
    const camera = seedCameraConsumer(svc, 'cam-1', 'user-A');
    const shown = {
      visible: true,
      cssWidth: 400,
      cssHeight: 300,
      role: 'focus' as const,
      focusedWindow: true,
    };
    const hidden = { ...shown, visible: false };

    // A pop-out opens: its card and share report, then scroll away and close.
    for (const source of ['camera', 'screen'] as const) {
      svc.setRemoteVideoRenderState('user-A', 'popout', shown, source);
      svc.setRemoteVideoRenderState('user-A', 'popout', hidden, source);
    }
    // Control: the hidden report did reach the pause machinery.
    expect(camera.pause).toHaveBeenCalledTimes(1);
    for (const source of ['camera', 'screen'] as const) {
      svc.removeRemoteVideoTile('user-A', 'popout', source);
    }
    svc.handleDocumentVisibilityChange(true);
    svc.setRemoteVideoVisibility('user-A', false, 'grid');
    svc.removeRemoteVideoTile('user-A', 'grid');
    svc.handleDocumentVisibilityChange(false);

    for (const audio of audios) {
      expect(audio.pause).not.toHaveBeenCalled();
      expect(emit).not.toHaveBeenCalledWith('pause-consumer', { consumerId: audio.id });
    }
  });

  it('render state emits set-preferred-layers for the owned camera consumer', () => {
    seedCameraConsumer(svc, 'cam-1', 'user-A');
    svc.setRemoteVideoRenderState('user-A', 'tile-1', {
      visible: true,
      cssWidth: 1280,
      cssHeight: 720,
      role: 'focus',
      focusedWindow: true,
    });
    expect(emit).toHaveBeenCalledWith('set-preferred-layers', {
      consumerId: 'cam-1',
      spatialLayer: 1,
      temporalLayer: 2,
      visible: true,
      cssWidth: 1280,
      cssHeight: 720,
      devicePixelRatio: 1,
      role: 'focus',
      focusedWindow: true,
      pressureStepDown: false,
    });
  });

  it('caps emitted DPR to the media-plane validator ceiling', () => {
    (globalThis as any).devicePixelRatio = 16;
    seedCameraConsumer(svc, 'cam-1', 'user-A');

    svc.setRemoteVideoRenderState('user-A', 'tile-1', {
      visible: true,
      cssWidth: 320,
      cssHeight: 180,
      role: 'focus',
      focusedWindow: true,
    });

    expect(emit).toHaveBeenCalledWith('set-preferred-layers', {
      consumerId: 'cam-1',
      spatialLayer: 2,
      temporalLayer: 2,
      visible: true,
      cssWidth: 320,
      cssHeight: 180,
      devicePixelRatio: 8,
      role: 'focus',
      focusedWindow: true,
      pressureStepDown: false,
    });
  });

  it('dedupes unchanged preferred layer emits for the same consumer', () => {
    seedCameraConsumer(svc, 'cam-1', 'user-A');
    const state = {
      visible: true,
      cssWidth: 1280,
      cssHeight: 720,
      role: 'focus' as const,
      focusedWindow: true,
    };

    svc.setRemoteVideoRenderState('user-A', 'tile-1', state);
    svc.setRemoteVideoRenderState('user-A', 'tile-1', state);

    expect(emit.mock.calls.filter(([event]) => event === 'set-preferred-layers')).toHaveLength(1);
  });

  it('re-emits when render metadata changes even if layer stays the same', () => {
    seedCameraConsumer(svc, 'cam-1', 'user-A');

    svc.setRemoteVideoRenderState('user-A', 'tile-1', {
      visible: true,
      cssWidth: 900,
      cssHeight: 600,
      role: 'focus',
      focusedWindow: true,
    });
    svc.setRemoteVideoRenderState('user-A', 'tile-1', {
      visible: true,
      cssWidth: 1000,
      cssHeight: 600,
      role: 'focus',
      focusedWindow: true,
    });

    expect(emit.mock.calls.filter(([event]) => event === 'set-preferred-layers')).toHaveLength(2);
  });

  it('visible focus tile keeps preferred layer above visible thumbnail regardless of update order', () => {
    seedCameraConsumer(svc, 'cam-1', 'user-A');

    svc.setRemoteVideoRenderState('user-A', 'thumb', {
      visible: true,
      cssWidth: 160,
      cssHeight: 90,
      role: 'thumbnail',
      focusedWindow: true,
    });
    svc.setRemoteVideoRenderState('user-A', 'focus', {
      visible: true,
      cssWidth: 1920,
      cssHeight: 1080,
      role: 'focus',
      focusedWindow: true,
    });

    expect(emit).toHaveBeenLastCalledWith('set-preferred-layers', {
      consumerId: 'cam-1',
      spatialLayer: 2,
      temporalLayer: 2,
      visible: true,
      cssWidth: 1920,
      cssHeight: 1080,
      devicePixelRatio: 1,
      role: 'focus',
      focusedWindow: true,
      pressureStepDown: false,
    });

    emit.mockClear();
    svc.setRemoteVideoRenderState('user-A', 'focus', {
      visible: true,
      cssWidth: 1280,
      cssHeight: 720,
      role: 'focus',
      focusedWindow: true,
    });
    svc.setRemoteVideoRenderState('user-A', 'thumb', {
      visible: true,
      cssWidth: 160,
      cssHeight: 90,
      role: 'thumbnail',
      focusedWindow: true,
    });

    expect(emit).toHaveBeenLastCalledWith('set-preferred-layers', {
      consumerId: 'cam-1',
      spatialLayer: 1,
      temporalLayer: 2,
      visible: true,
      cssWidth: 1280,
      cssHeight: 720,
      devicePixelRatio: 1,
      role: 'focus',
      focusedWindow: true,
      pressureStepDown: false,
    });
  });

  it('returns fallback when policy has no step left', () => {
    // thumbnail role forces spatial 0 unpressured; pressured clamps back to 0,
    // so pressured === unpressured and L2 fires
    seedCameraConsumer(svc, 'cam-1', 'user-A');
    svc.setRemoteVideoRenderState('user-A', 'thumb', {
      visible: true,
      cssWidth: 160,
      cssHeight: 90,
      role: 'thumbnail',
      focusedWindow: true,
    });
    emit.mockClear();

    svc.cameraLayeringEnabled = true;

    expect(svc.tryEmitCameraPressureLayerRequest('cam-1', 'red')).toBe('fallback');
    expect(svc.remoteVideoPressureByUser.has('user-A')).toBe(false);
    expect(emit).not.toHaveBeenCalledWith(
      'set-preferred-layers',
      expect.objectContaining({ pressureStepDown: true })
    );
  });

  it('green recovery clears camera pressure after hysteresis and re-emits normal demand', () => {
    seedCameraConsumer(svc, 'cam-1', 'user-A');
    svc.setRemoteVideoRenderState('user-A', 'focus', {
      visible: true,
      cssWidth: 1920,
      cssHeight: 1080,
      role: 'focus',
      focusedWindow: true,
    });
    svc.cameraLayeringEnabled = true;
    const unpressured = svc.computePreferredLayerPayloadForUser('user-A', false);
    // setRemoteVideoRenderState already emitted ordinary demand; clear so the assertion
    // below reads the PRESSURE emit rather than that earlier unpressured one.
    emit.mockClear();
    svc.tryEmitCameraPressureLayerRequest('cam-1', 'red');
    // Pin the pressured payload itself, not just the flag: this is the only assertion in
    // the suite on what a SUCCESSFUL pressure emit actually asks the SFU for, and the
    // inequality is directional — pressure may only ever request a smaller layer.
    const pressured = emit.mock.calls.find(([event]) => event === 'set-preferred-layers')?.[1];
    expect(pressured).toMatchObject({
      consumerId: 'cam-1',
      spatialLayer: 1,
      pressureStepDown: true,
    });
    expect(pressured.spatialLayer).toBeLessThan(unpressured.spatialLayer);
    emit.mockClear();

    svc.updateDecoderRecoveryState('green');
    svc.updateDecoderRecoveryState('green');

    // The map holds the STEP COUNT, not a bit: pinning 1 says how deep the
    // pressure went, which `toBe(true)` could not distinguish from step 2.
    expect(svc.remoteVideoPressureByUser.get('user-A')).toBe(1);
    expect(emit).not.toHaveBeenCalledWith(
      'set-preferred-layers',
      expect.objectContaining({ pressureStepDown: false })
    );

    svc.updateDecoderRecoveryState('green');

    expect(svc.remoteVideoPressureByUser.has('user-A')).toBe(false);
    expect(emit).toHaveBeenCalledWith('set-preferred-layers', {
      consumerId: 'cam-1',
      spatialLayer: 2,
      temporalLayer: 2,
      visible: true,
      cssWidth: 1920,
      cssHeight: 1080,
      devicePixelRatio: 1,
      role: 'focus',
      focusedWindow: true,
      pressureStepDown: false,
    });
  });
});

// ── The visibility rule (#1541; call pop-out rebuild, spec section 3.5) ──────

type Source = 'camera' | 'screen';

/** A surface that shows its source: intersecting, in a visible document. */
const SHOWING = { visible: true, focusedWindow: true };
/** A surface scrolled out of view in a visible document. */
const OUT_OF_VIEW = { visible: false, focusedWindow: true };

describe('voiceService visibility rule across documents (spec 3.5)', () => {
  let svc: any;
  let emit: ReturnType<typeof vi.fn>;
  let mainHidden: boolean;

  /** Change the main window's document and fire the real visibilitychange event. */
  function setMainHidden(hidden: boolean) {
    mainHidden = hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  }

  /** Report one surface the way useRenderStateReporter does. */
  function report(
    source: Source,
    tileId: string,
    state: { visible: boolean; focusedWindow: boolean },
    userId = 'user-a'
  ) {
    svc.setRemoteVideoRenderState(
      userId,
      tileId,
      { ...state, cssWidth: 320, cssHeight: 180, role: 'focus' },
      source
    );
  }

  function seed(source: Source, consumerId = `${source}-1`, userId = 'user-a') {
    const consumer = seedCameraConsumer(svc, consumerId, userId);
    svc.consumerMeta.set(consumerId, {
      source,
      producerUserId: userId,
      producerId: 'p-' + consumerId,
    });
    return consumer;
  }

  /** The last pause/resume the SFU was told for a consumer; undefined when never told. */
  function serverState(consumerId: string): string | undefined {
    return emit.mock.calls
      .filter(
        ([event, body]) =>
          (event === 'pause-consumer' || event === 'resume-consumer') &&
          body.consumerId === consumerId
      )
      .at(-1)?.[0];
  }

  function expectPaused(
    consumer: { id: string; paused: boolean },
    paused: boolean,
    reason = 'visibility'
  ) {
    expect(consumer.paused).toBe(paused);
    expect(svc.pauseCoordinator.hasReason(consumer.id, reason)).toBe(paused);
    if (paused) expect(serverState(consumer.id)).toBe('pause-consumer');
    else expect(serverState(consumer.id)).not.toBe('pause-consumer');
  }

  beforeEach(() => {
    svc = voiceService as any;
    // Also drops the tile, render-state and main-document state of an earlier test.
    svc.unregisterDocumentVisibilityListener();
    svc.consumers.clear();
    svc.consumerMeta.clear();
    svc.pauseCoordinator.reset();
    emit = vi.fn();
    svc.socket = { emit };
    mainHidden = false;
    vi.spyOn(document, 'hidden', 'get').mockImplementation(() => mainHidden);
    svc.registerDocumentVisibilityListener();
  });

  afterEach(() => {
    svc.unregisterDocumentVisibilityListener();
    svc.consumers.clear();
    svc.consumerMeta.clear();
    svc.pauseCoordinator.reset();
    vi.restoreAllMocks();
  });

  const SURFACES = {
    'no surface': [],
    'one surface showing': [SHOWING],
    'one surface not showing': [OUT_OF_VIEW],
    'two surfaces, one showing': [SHOWING, OUT_OF_VIEW],
  };

  it.each<[Source, 'visible' | 'hidden', keyof typeof SURFACES, boolean]>([
    ['camera', 'visible', 'no surface', false],
    ['camera', 'visible', 'one surface showing', false],
    ['camera', 'visible', 'one surface not showing', true],
    ['camera', 'visible', 'two surfaces, one showing', false],
    ['camera', 'hidden', 'no surface', true],
    ['camera', 'hidden', 'one surface showing', false],
    ['camera', 'hidden', 'one surface not showing', true],
    ['camera', 'hidden', 'two surfaces, one showing', false],
    ['screen', 'visible', 'no surface', false],
    ['screen', 'visible', 'one surface showing', false],
    ['screen', 'visible', 'one surface not showing', false],
    ['screen', 'visible', 'two surfaces, one showing', false],
    ['screen', 'hidden', 'no surface', true],
    ['screen', 'hidden', 'one surface showing', false],
    ['screen', 'hidden', 'one surface not showing', true],
    ['screen', 'hidden', 'two surfaces, one showing', false],
  ])('%s, main document %s, %s: paused is %s', (source, main, surfaces, paused) => {
    const consumer = seed(source);
    SURFACES[surfaces].forEach((state, i) => report(source, `tile-${i}`, state));

    setMainHidden(main === 'hidden');

    expectPaused(consumer, paused);
  });

  it('keeps a camera running when a pop-out shows it while the main window is minimized', () => {
    const consumer = seed('camera');
    report('camera', 'grid', SHOWING);
    report('camera', 'popout', SHOWING);

    setMainHidden(true);
    // The grid card's own document is now hidden; it still intersects its viewport.
    report('camera', 'grid', { visible: true, focusedWindow: false });

    expectPaused(consumer, false);
    expect(emit).not.toHaveBeenCalledWith('pause-consumer', { consumerId: consumer.id });
  });

  it.each([
    ['scrolls out of view', OUT_OF_VIEW],
    ['has its own document hidden', { visible: true, focusedWindow: false }],
  ])('pauses the camera when the pop-out surface %s and the main window is hidden', (_n, state) => {
    const consumer = seed('camera');
    report('camera', 'popout', SHOWING);
    setMainHidden(true);
    expectPaused(consumer, false);

    report('camera', 'popout', state);
    expectPaused(consumer, true);

    report('camera', 'popout', SHOWING);
    expectPaused(consumer, false);
  });

  it('pauses and resumes a screen as its pop-out surface stops and starts showing it', () => {
    const consumer = seed('screen');
    setMainHidden(true);
    expectPaused(consumer, true);

    report('screen', 'popout', SHOWING);
    expectPaused(consumer, false);

    report('screen', 'popout', OUT_OF_VIEW);
    expectPaused(consumer, true);
  });

  it('judges each producer by its own surfaces', () => {
    const cameraA = seed('camera', 'camera-a', 'user-a');
    const cameraB = seed('camera', 'camera-b', 'user-b');
    const screenA = seed('screen', 'screen-a', 'user-a');
    const screenB = seed('screen', 'screen-b', 'user-b');
    report('camera', 'popout-cam', SHOWING, 'user-a');
    report('screen', 'popout-screen', SHOWING, 'user-a');

    setMainHidden(true);

    expectPaused(cameraA, false);
    expectPaused(screenA, false);
    expectPaused(cameraB, true);
    expectPaused(screenB, true);
  });

  it('a camera surface does not keep that user screen running, nor the reverse', () => {
    const camera = seed('camera');
    const screen = seed('screen');
    report('camera', 'popout', SHOWING);
    setMainHidden(true);
    expectPaused(camera, false);
    expectPaused(screen, true);

    svc.removeRemoteVideoTile('user-a', 'popout', 'camera');
    report('screen', 'popout-screen', SHOWING);
    expectPaused(camera, true);
    expectPaused(screen, false);
  });

  describe('removing a surface', () => {
    it.each<[Source, boolean, boolean]>([
      ['camera', true, true],
      ['camera', false, false],
      ['screen', true, true],
      ['screen', false, false],
    ])(
      '%s, last showing surface removed, main hidden %s: paused is %s',
      (source, hidden, paused) => {
        const consumer = seed(source);
        report(source, 'popout', SHOWING);
        setMainHidden(hidden);
        expectPaused(consumer, false);

        svc.removeRemoteVideoTile('user-a', 'popout', source);

        expectPaused(consumer, paused);
      }
    );

    it.each<[Source, boolean]>([
      ['camera', true],
      // A screen ignores an out-of-view surface while the main window is visible.
      ['screen', false],
    ])(
      '%s, showing surface removed beside an out-of-view one in a visible window: paused is %s',
      (source, paused) => {
        const consumer = seed(source);
        report(source, 'popout', SHOWING);
        report(source, 'grid', OUT_OF_VIEW);
        expectPaused(consumer, false);

        svc.removeRemoteVideoTile('user-a', 'popout', source);

        expectPaused(consumer, paused);
      }
    );

    it.each<Source>(['camera', 'screen'])(
      '%s stays running while another showing surface remains',
      (source) => {
        const consumer = seed(source);
        report(source, 'popout', SHOWING);
        report(source, 'popout-2', SHOWING);
        setMainHidden(true);

        svc.removeRemoteVideoTile('user-a', 'popout', source);

        expectPaused(consumer, false);
      }
    );
  });

  describe('main document visibilitychange', () => {
    it('re-evaluates camera and screen consumers on hide and on restore', () => {
      const camera = seed('camera');
      const screen = seed('screen');

      setMainHidden(true);
      expectPaused(camera, true);
      expectPaused(screen, true);

      setMainHidden(false);
      expectPaused(camera, false);
      expectPaused(screen, false);
      expect(serverState(camera.id)).toBe('resume-consumer');
      expect(serverState(screen.id)).toBe('resume-consumer');
    });

    it.each<[Source, 'ignis' | 'stream-mute']>([
      ['camera', 'ignis'],
      ['screen', 'ignis'],
      ['camera', 'stream-mute'],
      ['screen', 'stream-mute'],
    ])('clearing visibility on a %s consumer keeps its %s pause', (source, reason) => {
      const consumer = seed(source);
      svc.pauseCoordinator.addReason(consumer.id, reason);
      setMainHidden(true);
      expect(svc.pauseCoordinator.hasReason(consumer.id, 'visibility')).toBe(true);

      setMainHidden(false);

      expect(svc.pauseCoordinator.hasReason(consumer.id, 'visibility')).toBe(false);
      expect(svc.pauseCoordinator.hasReason(consumer.id, reason)).toBe(true);
      expect(consumer.paused).toBe(true);
      expect(consumer.resume).not.toHaveBeenCalled();
      // ignis holds local decode only; stream-mute holds the server side too.
      expect(serverState(consumer.id)).toBe(
        reason === 'ignis' ? 'resume-consumer' : 'pause-consumer'
      );
    });

    it('a pop-out surface showing does not clear an ignis pause', () => {
      const consumer = seed('camera');
      svc.pauseCoordinator.addReason(consumer.id, 'ignis');
      setMainHidden(true);

      report('camera', 'popout', SHOWING);

      expect(svc.pauseCoordinator.hasReason(consumer.id, 'visibility')).toBe(false);
      expect(consumer.paused).toBe(true);
    });
  });

  describe('registerDocumentVisibilityListener', () => {
    /** Start over as a call that begins with the main window in the given state. */
    function registerWith(hidden: boolean) {
      svc.unregisterDocumentVisibilityListener();
      mainHidden = hidden;
      svc.registerDocumentVisibilityListener();
    }

    it.each([
      ['hidden', true],
      ['visible', false],
    ])('registered while the main window is %s: a new camera paused is %s', (_n, hidden) => {
      registerWith(hidden);
      const consumer = seed('camera');

      svc.applyInitialConsumerPauseReasons(consumer.id, 'camera', 'user-a');

      expectPaused(consumer, hidden);
    });

    it.each([
      ['hidden', true],
      ['visible', false],
    ])('registered while the main window is %s: a new screen paused is %s', (_n, hidden) => {
      registerWith(hidden);
      const consumer = seed('screen');

      svc.applyInitialConsumerPauseReasons(consumer.id, 'screen', 'user-a');

      expectPaused(consumer, hidden);
    });

    it('leaves a new screen running when a surface already shows it', () => {
      registerWith(true);
      report('screen', 'popout', SHOWING);
      const consumer = seed('screen');

      svc.applyInitialConsumerPauseReasons(consumer.id, 'screen', 'user-a');

      expectPaused(consumer, false);
    });

    it('resumes a new screen that started paused once a surface shows it', () => {
      registerWith(true);
      const consumer = seed('screen');
      svc.applyInitialConsumerPauseReasons(consumer.id, 'screen', 'user-a');
      expectPaused(consumer, true);

      report('screen', 'popout', SHOWING);

      expectPaused(consumer, false);
    });

    it.each([
      ['hidden', true],
      ['visible', false],
    ])(
      'registered while the main window is %s: a screen out of view is paused is %s',
      (_n, hidden) => {
        registerWith(hidden);
        const consumer = seed('screen');

        report('screen', 'popout', OUT_OF_VIEW);

        expectPaused(consumer, hidden);
      }
    );
  });
});
