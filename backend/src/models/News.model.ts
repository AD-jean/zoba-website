import mongoose, { Document, Schema } from 'mongoose';

export interface INewsletterTrace {
  status: 'sending' | 'done';
  /** Identifie l'envoi en cours : un envoi repris ailleurs arrete l'ancien. */
  runId: string;
  startedAt: Date;
  heartbeatAt: Date;
  finishedAt?: Date;
  /** Abonnes servis, tous envois confondus. */
  sent: number;
  /** Echecs du dernier envoi. */
  failed: number;
  lastError?: string;
}

export interface INews extends Document {
  title: string;
  content: string;
  excerpt: string;
  image?: string;
  author: string;
  category: string;
  published: boolean;
  publishedAt: Date;
  newsletter?: INewsletterTrace;
  newsletterSentTo?: mongoose.Types.ObjectId[];
  createdAt: Date;
  updatedAt: Date;
}

const NewsSchema: Schema = new Schema(
  {
    title: { type: String, required: true, trim: true },
    content: { type: String, required: true, trim: true },
    excerpt: { type: String, required: true, trim: true },
    image: { type: String },
    author: { type: String, default: 'Administration ZOBA', trim: true },
    category: { type: String, default: 'General', trim: true },
    published: { type: Boolean, default: true },
    publishedAt: { type: Date, default: Date.now },
    // select: false : ni la trace d'envoi ni les abonnes servis ne sortent par l'API publique.
    newsletter: {
      type: new Schema(
        {
          status: { type: String, enum: ['sending', 'done'], required: true },
          runId: { type: String, required: true },
          startedAt: { type: Date, required: true },
          heartbeatAt: { type: Date, required: true },
          finishedAt: { type: Date },
          sent: { type: Number, default: 0 },
          failed: { type: Number, default: 0 },
          lastError: { type: String }
        },
        { _id: false }
      ),
      select: false
    },
    newsletterSentTo: { type: [Schema.Types.ObjectId], select: false, default: undefined }
  },
  { timestamps: true }
);

// Sert la requete publique la plus frequente : GET /news (published:true, tri publishedAt desc).
NewsSchema.index({ published: 1, publishedAt: -1 });

export default mongoose.model<INews>('News', NewsSchema);
