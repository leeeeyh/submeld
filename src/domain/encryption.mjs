import { Encrypter, armor } from 'age-encryption';
import { AppError } from './errors.mjs';
import { optionalText } from './validation.mjs';

export function recipientsFrom(value) {
  const recipients = [
    ...new Set(optionalText(value, 'age 公钥', 3000).split(/\s+/).filter(Boolean)),
  ];
  const encrypter = new Encrypter();
  try {
    for (const recipient of recipients) encrypter.addRecipient(recipient);
    return recipients.join('\n');
  } catch {
    throw new AppError('请输入有效的 age 公钥，每行一个');
  }
}

export async function encryptArtifact(artifact, recipients) {
  if (!recipients) return artifact;
  const encrypter = new Encrypter();
  for (const recipient of recipients.split('\n')) encrypter.addRecipient(recipient);
  return {
    text: armor.encode(await encrypter.encrypt(artifact.text)),
    type: 'text/plain',
    filename: `${artifact.filename}.age`,
  };
}
