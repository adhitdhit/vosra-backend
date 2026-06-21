const { RtcTokenBuilder, RtcRole } = require('agora-access-token');

module.exports = (req, res) => {
  try {
    const { channel, uid } = req.query;
    
    const appId = process.env.APP_ID;
    const appCertificate = process.env.APP_CERTIFICATE;
    
    console.log('APP_ID:', appId ? 'Exists' : 'Missing');
    console.log('APP_CERTIFICATE:', appCertificate ? 'Exists' : 'Missing');
    
    if (!appId || !appCertificate) {
      return res.status(500).json({ 
        error: 'Missing environment variables',
        appId: appId ? 'Exists' : 'Missing',
        appCertificate: appCertificate ? 'Exists' : 'Missing'
      });
    }
    
    if (!channel || !uid) {
      return res.status(400).json({ error: 'Channel and UID are required' });
    }
    
    const role = RtcRole.PUBLISHER;
    const expirationTimeInSeconds = 3600;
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
  } catch (error) {
    console.error('Token generation error:', error);
    res.status(500).json({ 
      error: 'Failed to generate token',
      message: error.message 
    });
  }
};