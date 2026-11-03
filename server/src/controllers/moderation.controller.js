'use strict';

const moderationService = require('../services/moderation.service');
const meetingService = require('../services/meeting.service');

async function updateSettings(req, res, next) {
  try {
    const updated = await meetingService.updateMeetingSettings(req.params.code, req.user.id, req.body);
    // Tell everyone via socket
    const io = req.app.get('io');
    if (io && io.meetflow) {
      io.to(io.meetflow.meetingRoom(updated.code)).emit('meeting:settings_updated', updated);
    }
    res.json(updated);
  } catch (error) {
    next(error);
  }
}

async function lockMeeting(req, res, next) {
  try {
    const result = await moderationService.lockMeeting(req.params.code, req.user.id, req.body.locked);
    
    // Notify room
    const io = req.app.get('io');
    if (io && io.meetflow) {
      io.to(io.meetflow.meetingRoom(req.params.code)).emit('meeting:locked', { locked: result.locked });
    }
    
    res.json(result);
  } catch (error) {
    next(error);
  }
}

async function removeParticipant(req, res, next) {
  try {
    const result = await moderationService.removeParticipant(req.params.code, req.user.id, req.params.participantId);
    
    // Disconnect the user via Socket
    const io = req.app.get('io');
    if (io && io.meetflow) {
      io.meetflow.evict(result.code, result.removedId, { reason: 'REMOVED_BY_HOST' });
    }
    
    res.json(result);
  } catch (error) {
    next(error);
  }
}

async function muteParticipant(req, res, next) {
  try {
    const result = await moderationService.muteParticipant(req.params.code, req.user.id, req.params.participantId, req.body.muted);
    
    // Notify room via socket
    const io = req.app.get('io');
    if (io && io.meetflow) {
      io.to(io.meetflow.meetingRoom(req.params.code)).emit('participant:muted', {
        participantId: result.participantId,
        muted: result.muted
      });
    }
    
    res.json(result);
  } catch (error) {
    next(error);
  }
}

async function endMeetingForAll(req, res, next) {
  try {
    const result = await moderationService.endMeetingForAll(req.params.code, req.user.id);
    
    const io = req.app.get('io');
    if (io && io.meetflow) {
      // Notify all users first
      io.to(io.meetflow.meetingRoom(result.code)).emit('meeting:ended', { byHost: true });
      // Then force disconnect them
      io.meetflow.evictRoom(result.code);
    }
    
    res.json(result);
  } catch (error) {
    next(error);
  }
}

module.exports = {
  updateSettings,
  lockMeeting,
  removeParticipant,
  muteParticipant,
  endMeetingForAll
};
