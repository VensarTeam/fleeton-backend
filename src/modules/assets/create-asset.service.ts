import { randomUUID } from 'node:crypto';
import { createB3Storage, type AssetStorage, type StoredObject } from '../../core/b3-storage';
import { HttpError } from '../../core/http-error';
import { validateAssetFile, type DocumentMetadata, type ValidatedFile } from './asset-documents.validation';
import { newAssetRepository, AssetCommitUncertainError, type NewAssetRepository } from './create-asset.repository';
import { newAsset, newAssetDocuments, syncDocumentExpiries } from './create-asset.validation';

export function createNewAssetService(repository: NewAssetRepository = newAssetRepository, storageFactory: () => AssetStorage = createB3Storage) {
  return {
    async create(input: unknown, metadata: unknown, files: Express.Multer.File[], userId: string) {
      const asset = newAsset(input);
      const documents = newAssetDocuments(metadata, files.length);
      syncDocumentExpiries(asset, documents);
      // Validate every file before transmitting any of them or opening a SQL transaction.
      const validated: ValidatedFile[] = [];
      for (let index = 0; index < files.length; index++) validated.push(await validateAssetFile(files[index], documents[index].documentType));
      await repository.validate(asset);
      const storage = files.length ? storageFactory() : undefined;
      const uploaded: StoredObject[] = [];
      let phase = 'upload';
      try {
        for (const file of validated) uploaded.push(await storage!.put(storage!.prefix(asset) + randomUUID() + file.extension, file));
        phase = 'database';
        return await repository.create(asset, documents.map((document: DocumentMetadata, index) => ({ metadata: document, file: validated[index], filePath: uploaded[index].key })), userId);
      } catch (error) {
        // A lost commit acknowledgement must not delete files that SQL may reference.
        if (error instanceof AssetCommitUncertainError) {
          console.error('Asset commit reconciliation required:', { accnt: asset.accnt, subcode: asset.subcode, mjCode: asset.mjCode, objects: uploaded });
          throw new HttpError(503, 'Asset save could not be confirmed. Check whether the asset exists before retrying.');
        }
        let cleanupFailed = false;
        for (const object of uploaded) {
          try { await storage!.remove(object); }
          catch { cleanupFailed = true; console.error('New asset storage cleanup required:', object); }
        }
        if (cleanupFailed) throw new HttpError(500, 'Asset creation failed. Storage cleanup requires attention.');
        if (error instanceof HttpError) throw error;
        console.error('Asset creation failed:', error);
        throw new HttpError(phase === 'upload' ? 502 : 500, phase === 'upload' ? 'B3 upload failed. The asset was not created; completed uploads were removed.' : 'Asset creation failed. Completed uploads were removed.');
      }
    },
  };
}
export const newAssetService = createNewAssetService();
