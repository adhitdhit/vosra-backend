const { RtcTokenBuilder, RtcRole } = require('agora-access-token');

module.exports = (req, res) => {
  const { channel, uid } = req.query;
  
  const appId = process.env.APP_ID;
  const appCertificate = process.env.APP_CERTIFICATE;
  
  if (!channel || !uid) {
    return res.status(400).json({ error: 'Channel and UID are required' });
  }
  
  const role = RtcRole.PUBLISHER;
  const expirationTimeInSeconds = 3600; // 1 jam
  const currentTimestamp = Math.floor(Date.now() / 1000);
  const privilegeExpiredTs = currentTimestamp + expirationTimeInSeconds;

  const token = RtcTokenBuilder.buildTokenWithUid(
    appId,
    appCertificate,
    channel,
    parseInt(uid),
    role,
    privilegeExpiredTs
  );

  res.setHeader('Access-Control-Allow-Origin', '*');
  res.json({ 
    token, 
    appId,
    channel,
    uid: parseInt(uid),
    expireTime: privilegeExpiredTs 
  });
};