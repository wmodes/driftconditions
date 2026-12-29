/**
 * @file castSender.js - Google Cast web sender for the live stream.
 */

/* global cast, chrome */

/**
 * Wraps the Google Cast Web Sender SDK: finds devices, holds the session,
 * loads the live stream and pushes mix metadata to the receiver.
 * The SDK exists only in Chromium browsers; elsewhere nothing is ever available.
 */
class CastSender {
  /**
   * @param {Object} options
   * @param {string} options.receiverAppId - Registered Cast receiver application ID.
   * @param {string} options.namespace - Custom message namespace the receiver listens on.
   * @param {string} options.sdkURL - Address of the Cast sender SDK script.
   * @param {string} options.streamURL - Live stream to play on the device.
   * @param {string} options.contentType - MIME type of the stream.
   * @param {string} options.title - Title shown by the device.
   * @param {string} options.subtitle - Subtitle shown by the device.
   * @param {string} options.nameFont - Google Fonts family for the title on the device.
   * @param {number} options.sendRetries - Extra tries for a failed metadata send.
   * @param {number} options.sendRetryDelayMs - Wait between those tries.
   * @param {function} options.onChange - Called with {available, connected, resumed}.
   */
  constructor(options) {
    this.options = options;
    this.context = null;
    this.latestMetadata = null;
  }

  /** Load the SDK (once per page) and start watching for devices and sessions. */
  init() {
    if (window.cast?.framework) {
      this.setup();
      return;
    }
    window.__onGCastApiAvailable = (isAvailable) => {
      if (isAvailable) this.setup();
    };
    if (!document.querySelector(`script[src="${this.options.sdkURL}"]`)) {
      const script = document.createElement('script');
      script.src = this.options.sdkURL;
      document.head.appendChild(script);
    }
  }

  setup() {
    this.context = cast.framework.CastContext.getInstance();
    this.context.setOptions({
      receiverApplicationId: this.options.receiverAppId,
      autoJoinPolicy: chrome.cast.AutoJoinPolicy.ORIGIN_SCOPED,
    });
    const { CAST_STATE_CHANGED, SESSION_STATE_CHANGED } = cast.framework.CastContextEventType;
    this.castStateListener = () => this.report();
    this.sessionListener = ({ sessionState }) => {
      this.report(sessionState === cast.framework.SessionState.SESSION_RESUMED);
    };
    this.context.addEventListener(CAST_STATE_CHANGED, this.castStateListener);
    this.context.addEventListener(SESSION_STATE_CHANGED, this.sessionListener);
    this.report();
  }

  report(resumed = false) {
    const state = this.context.getCastState();
    this.options.onChange({
      available: state !== cast.framework.CastState.NO_DEVICES_AVAILABLE,
      connected: state === cast.framework.CastState.CONNECTED,
      resumed,
    });
  }

  dispose() {
    window.__onGCastApiAvailable = null;
    if (!this.context) return;
    const { CAST_STATE_CHANGED, SESSION_STATE_CHANGED } = cast.framework.CastContextEventType;
    this.context.removeEventListener(CAST_STATE_CHANGED, this.castStateListener);
    this.context.removeEventListener(SESSION_STATE_CHANGED, this.sessionListener);
  }

  get session() {
    return this.context?.getCurrentSession() ?? null;
  }

  /** Open the browser's device picker (or the stop-casting panel). */
  async requestSession() {
    try {
      await this.context?.requestSession();
    } catch (error) {
      if (error !== 'cancel') console.warn('Cast session error:', error);
    }
  }

  /**
   * Load the live stream on the device. A live stream can't be resumed,
   * so starting again after a stop is always a fresh load.
   * @param {Object} params
   * @param {boolean} params.autoplay - Start playing immediately.
   * @param {string|null} params.coverImage - Absolute cover image URL.
   * @param {string[]} params.tracks - Clip titles in the current mix.
   */
  async load({ autoplay, coverImage, tracks }) {
    if (!this.session) return;
    const { streamURL, contentType, title, subtitle, nameFont } = this.options;
    const media = new chrome.cast.media.MediaInfo(streamURL, contentType);
    media.streamType = chrome.cast.media.StreamType.LIVE;
    media.metadata = new chrome.cast.media.GenericMediaMetadata();
    media.metadata.title = title;
    media.metadata.subtitle = subtitle;
    media.metadata.images = coverImage ? [new chrome.cast.Image(coverImage)] : [];
    media.customData = { appName: title, nameFont };
    const request = new chrome.cast.media.LoadRequest(media);
    request.autoplay = autoplay;
    try {
      await this.session.loadMedia(request);
      this.sendMetadata({ coverImage, tracks });
    } catch (error) {
      console.warn('Cast load error:', error);
    }
  }

  /** Stop the stream on the device but stay connected. */
  stop() {
    const media = this.session?.getMediaSession();
    media?.stop(new chrome.cast.media.StopRequest(), () => {}, (error) => {
      console.warn('Cast stop error:', error);
    });
  }

  /** @returns {boolean} Whether the device is currently playing or buffering. */
  isPlaying() {
    const playerState = this.session?.getMediaSession()?.playerState;
    return playerState === 'PLAYING' || playerState === 'BUFFERING';
  }

  /**
   * Push the current mix's cover and clip titles to the device. The channel
   * can lag behind the session, so a failed send is retried (as the mobile app
   * does), unless newer metadata has replaced it in the meantime.
   * @param {Object} metadata
   * @param {string|null} metadata.coverImage - Absolute cover image URL.
   * @param {string[]} metadata.tracks - Clip titles in the current mix.
   */
  sendMetadata({ coverImage, tracks }) {
    this.latestMetadata = { coverImage, tracks };
    this.trySend(this.latestMetadata, this.options.sendRetries);
  }

  async trySend(metadata, retriesLeft) {
    if (metadata !== this.latestMetadata || !this.session) return;
    try {
      await this.session.sendMessage(this.options.namespace, metadata);
    } catch (error) {
      if (retriesLeft <= 0) {
        console.warn('Cast metadata error:', error);
        return;
      }
      setTimeout(() => this.trySend(metadata, retriesLeft - 1), this.options.sendRetryDelayMs);
    }
  }
}

export default CastSender;
