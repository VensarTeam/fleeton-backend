import { randomUUID } from 'node:crypto';
import { createB3Storage } from '../../core/b3-storage';
import type { AssetStorage } from '../../core/b3-storage';
import { HttpError } from '../../core/http-error';
import { assetDocumentsRepository } from './asset-documents.repository';
import type { AssetDocumentsRepository } from './asset-documents.repository';
import { validateAssetFile } from './asset-documents.validation';
import type { AssetReference, DocumentMetadata } from './asset-documents.validation';
export function createAssetDocumentsService(repository: AssetDocumentsRepository = assetDocumentsRepository, storageFactory: () => AssetStorage = createB3Storage) {
  let storage: AssetStorage | undefined;
  const getStorage = () => storage ??= storageFactory();
  return {
    async listAll() { return repository.listAll(); },
    async listPhotos() {
      return (await repository.listPhotos()).map(({documentId,accnt,subcode,mjCode,documentNo,isActive,fileName})=>({documentId,accnt,subcode,mjCode,documentNo,isActive,fileName}));
    },
    async upload(reference: AssetReference, metadata: DocumentMetadata, file: Express.Multer.File | undefined, createdBy: string) {
      if (!await repository.exists(reference)) throw new HttpError(404, 'Asset not found for accnt, subcode and mjCode.');
      const validated = await validateAssetFile(file, metadata.documentType);
      const store = getStorage();
      const key = store.prefix(reference) + randomUUID() + validated.extension;
      let object;
      try { object = await store.put(key, validated); }
      catch (error) { if (error instanceof HttpError) throw error; throw new HttpError(502, 'B3 Cloud upload failed. No document metadata was saved.'); }
      try {
        return await repository.insert(reference, metadata, validated, object.key, createdBy);
      } catch (error) {
        try { await store.remove(object); }
        catch { console.error('Asset upload cleanup required:', { key: object.key, versionId: object.versionId }); throw new HttpError(500, 'Document metadata could not be saved. Storage cleanup requires attention.'); }
        if (error instanceof HttpError) throw error;
        throw new HttpError(500, 'Document metadata could not be saved. The uploaded file was removed.');
      }
    },
    async list(reference: AssetReference) {
      if (!await repository.exists(reference)) throw new HttpError(404, 'Asset not found.');
      return repository.list(reference);
    },
    async download(reference: AssetReference, id: string) {
      const document = await repository.find(reference, id);
      if (!document) throw new HttpError(404, 'Asset document not found.');
      const store = getStorage();
      if (!document.filePath.startsWith(store.prefix(reference))) throw new HttpError(409, 'The document does not have a managed B3 path.');
      try { return { documentId: document.documentId, fileName: document.fileName, url: await store.download(document.filePath, document.fileName), expiresIn: 300 }; }
      catch (error) { if (error instanceof HttpError) throw error; throw new HttpError(502, 'B3 Cloud download is unavailable.'); }
    },
    async removeImage(reference: AssetReference, id: string, userId: string) {
      const document = await repository.find(reference, id);
      if (!document || document.documentType !== 'ASSET_IMAGE') throw new HttpError(404, 'Asset photo not found.');
      // Retain the private object for recovery; remove it from active galleries only.
      await repository.deactivateImage(reference, id, userId);
    },
  };
}
export const assetDocumentsService = createAssetDocumentsService();
