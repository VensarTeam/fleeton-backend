const supportEmail = 'info@vensar.com'
export const vensarLogoCid = 'vensar-logo'

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

export function buildLoginCodeEmail(code: string, recipientName?: string): { subject: string; text: string; html: string } {
  const name = recipientName?.trim() || 'there'
  const intro = `Hi ${name}, we received a request to sign in to Vensar FleetON. Use the code below to continue.`
  const subject = 'Vensar FleetON: Your verification code'
  const text = [
    intro,
    '',
    `Verification code: ${code}`,
    'This code expires in 5 minutes and can be used once.',
    '',
    'Keep this code private. Vensar will never ask you to share a verification code by phone, chat, or email.',
    '',
    "Wasn't this you? You can ignore this email. The code will expire automatically and cannot be used again after a successful sign-in.",
    '',
    'Thanks,',
    'The Vensar Team',
    `Need help? ${supportEmail}`,
  ].join('\n')

  const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${subject}</title></head>
<body style="margin:0;padding:0;background:#e8eef5;font-family:Arial,Helvetica,sans-serif;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#e8eef5;padding:24px 12px;">
    <tr><td align="center">
      <table role="presentation" width="560" cellspacing="0" cellpadding="0" style="max-width:560px;width:100%;background:#ffffff;border-radius:16px;overflow:hidden;">
        <tr><td align="center" style="padding:32px 36px 8px;">
          <img src="cid:${vensarLogoCid}" alt="Vensar" width="220" style="display:block;width:220px;max-width:100%;height:auto;border:0;">
          <p style="margin:6px 0 0;font-size:11px;letter-spacing:3px;font-weight:700;color:#18376e;">FLEETON</p>
        </td></tr>
        <tr><td style="padding:34px 36px 8px;">
          <p style="margin:0 0 12px;font-size:11px;letter-spacing:1.6px;font-weight:700;color:#397bfa;text-transform:uppercase;">Sign-in verification</p>
          <h1 style="margin:0 0 16px;font-size:28px;line-height:1.2;color:#111a30;font-weight:800;">Your verification code</h1>
          <p style="margin:0;font-size:15px;line-height:1.55;color:#637895;">${escapeHtml(intro)}</p>
        </td></tr>
        <tr><td style="padding:24px 36px;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f1f6fb;border-radius:14px;">
            <tr><td style="padding:22px 24px 8px;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr>
                <td style="font-size:11px;letter-spacing:1.4px;font-weight:700;color:#91a2bb;text-transform:uppercase;">Verification code</td>
                <td align="right" style="font-size:12px;color:#91a2bb;">5 min</td>
              </tr></table>
            </td></tr>
            <tr><td align="center" style="padding:10px 16px 6px;font-size:36px;letter-spacing:10px;font-weight:800;color:#102b64;font-family:Arial,Helvetica,sans-serif;">${escapeHtml(code)}</td></tr>
            <tr><td align="center" style="padding:0 24px 8px;font-size:13px;color:#637895;">This code can be used once.</td></tr>
            <tr><td align="center" style="padding:0 24px 22px;font-size:12px;color:#91a2bb;">Select the code above to copy it. On mobile, touch and hold it.</td></tr>
          </table>
        </td></tr>
        <tr><td style="padding:0 36px 8px;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f7f9fc;border-left:4px solid #1e3a8a;border-radius:8px;"><tr>
            <td style="padding:14px 16px;font-size:13px;line-height:1.5;color:#34445e;"><strong>Keep this code private.</strong> Vensar will never ask you to share a verification code by phone, chat, or email.</td>
          </tr></table>
        </td></tr>
        <tr><td style="padding:28px 36px 8px;">
          <p style="margin:0 0 8px;font-size:16px;font-weight:800;color:#111a30;">Wasn't this you?</p>
          <p style="margin:0;font-size:14px;line-height:1.55;color:#637895;">You can ignore this email. The code will expire automatically and cannot be used again after a successful sign-in.</p>
        </td></tr>
        <tr><td style="padding:28px 36px 36px;font-size:14px;line-height:1.5;color:#111a30;">Thanks,<br><strong>The Vensar Team</strong></td></tr>
      </table>
      <p style="margin:18px 0 0;font-size:12px;color:#91a2bb;">Need help? <a href="mailto:${supportEmail}" style="color:#637895;text-decoration:none;">${supportEmail}</a></p>
    </td></tr>
  </table>
</body>
</html>`

  return { subject, text, html }
}

