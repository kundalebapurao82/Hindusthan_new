import { env } from '../../config/env';

export interface SmsAdapter {
  sendOtp(mobile: string, otp: string, username: string): Promise<void>;
}

class ConsoleSmsAdapter implements SmsAdapter {
  async sendOtp(mobile: string, otp: string, username: string): Promise<void> {
    console.log(
      `[SMS OTP - DEV] User: ${username} | Mobile: ${mobile} | OTP: ${otp} (expires in 5 minutes)`
    );
  }
}

class Msg91SmsAdapter implements SmsAdapter {
  async sendOtp(mobile: string, otp: string): Promise<void> {
    if (!env.MSG91_AUTH_KEY || !env.MSG91_TEMPLATE_ID) {
      throw new Error('MSG91 credentials are not configured');
    }
    const response = await fetch('https://control.msg91.com/api/v5/otp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        authkey: env.MSG91_AUTH_KEY,
      },
      body: JSON.stringify({
        template_id: env.MSG91_TEMPLATE_ID,
        mobile: `91${mobile}`,
        otp,
      }),
    });
    if (!response.ok) {
      throw new Error(`MSG91 OTP send failed with status ${response.status}`);
    }
  }
}

class Fast2SmsAdapter implements SmsAdapter {
  async sendOtp(mobile: string, otp: string): Promise<void> {
    if (!env.FAST2SMS_API_KEY) {
      throw new Error('FAST2SMS_API_KEY is not configured');
    }
    const response = await fetch('https://www.fast2sms.com/dev/bulkV2', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        authorization: env.FAST2SMS_API_KEY,
      },
      body: JSON.stringify({
        route: 'otp',
        variables_values: otp,
        numbers: mobile,
      }),
    });
    if (!response.ok) {
      throw new Error(`Fast2SMS OTP send failed with status ${response.status}`);
    }
  }
}

class TwilioSmsAdapter implements SmsAdapter {
  async sendOtp(mobile: string, otp: string): Promise<void> {
    if (!env.TWILIO_ACCOUNT_SID || !env.TWILIO_AUTH_TOKEN || !env.TWILIO_FROM_NUMBER) {
      throw new Error('Twilio credentials are not configured');
    }
    const auth = Buffer.from(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`).toString(
      'base64'
    );
    const body = new URLSearchParams({
      To: `+91${mobile}`,
      From: env.TWILIO_FROM_NUMBER,
      Body: `Your M/S Hindustan-Brassiers password reset OTP is ${otp}. Valid for 5 minutes.`,
    });
    const response = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${env.TWILIO_ACCOUNT_SID}/Messages.json`,
      {
        method: 'POST',
        headers: {
          Authorization: `Basic ${auth}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body,
      }
    );
    if (!response.ok) {
      throw new Error(`Twilio OTP send failed with status ${response.status}`);
    }
  }
}

let customAdapterOverride: SmsAdapter | null = null;

export function setSmsAdapterForTesting(adapter: SmsAdapter | null): void {
  customAdapterOverride = adapter;
}

export function getSmsAdapter(): SmsAdapter {
  if (customAdapterOverride) {
    return customAdapterOverride;
  }
  if (env.NODE_ENV === 'development' || env.SMS_PROVIDER === 'console') {
    return new ConsoleSmsAdapter();
  }
  switch (env.SMS_PROVIDER) {
    case 'msg91':
      return new Msg91SmsAdapter();
    case 'fast2sms':
      return new Fast2SmsAdapter();
    case 'twilio':
      return new TwilioSmsAdapter();
    default:
      return new ConsoleSmsAdapter();
  }
}
