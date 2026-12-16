import crypto from 'crypto';
import mongoose, { Document, Schema } from 'mongoose';

export interface ISubscriber extends Document {
  email: string;
  active: boolean;
  /** Secret du lien de desinscription ; absent des abonnes anterieurs a cette fonction. */
  unsubscribeToken?: string;
  createdAt: Date;
  updatedAt: Date;
}

export const newUnsubscribeToken = (): string => crypto.randomBytes(24).toString('base64url');

const SubscriberSchema: Schema = new Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    active: { type: Boolean, default: true },
    // select: false => jamais renvoye par les listes de l'admin.
    unsubscribeToken: { type: String, select: false }
  },
  { timestamps: true }
);

SubscriberSchema.index({ unsubscribeToken: 1 }, { unique: true, sparse: true });

export default mongoose.model<ISubscriber>('Subscriber', SubscriberSchema);
