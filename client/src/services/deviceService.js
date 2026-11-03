/**
 * Wraps browser MediaDevices API for Phase 8 Device Settings.
 */
export const deviceService = {
  async enumerate() {
    if (!navigator.mediaDevices?.enumerateDevices) {
      return { audioInput: [], videoInput: [], audioOutput: [] };
    }
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      return devices.reduce(
        (acc, dev) => {
          if (dev.kind === 'audioinput') acc.audioInput.push(dev);
          else if (dev.kind === 'videoinput') acc.videoInput.push(dev);
          else if (dev.kind === 'audiooutput') acc.audioOutput.push(dev);
          return acc;
        },
        { audioInput: [], videoInput: [], audioOutput: [] }
      );
    } catch (err) {
      return { audioInput: [], videoInput: [], audioOutput: [] };
    }
  },

  supportsSetSinkId(element) {
    return typeof element?.setSinkId === 'function';
  }
};
