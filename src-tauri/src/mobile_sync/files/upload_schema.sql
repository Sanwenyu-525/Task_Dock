-- v132：上传幂等键按设备隔离；旧记录继续为 NULL，保留旧入口每次创建的语义。
ALTER TABLE mobile_files ADD COLUMN client_transfer_id TEXT;
ALTER TABLE mobile_files ADD COLUMN upload_request_name TEXT;
CREATE UNIQUE INDEX idx_mobile_files_client_transfer
    ON mobile_files(device_id, client_transfer_id)
    WHERE client_transfer_id IS NOT NULL;
