-- AlterTable
ALTER TABLE "User" ADD COLUMN     "managerId" TEXT;

-- CreateTable
CREATE TABLE "CatalogCategory" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "icon" TEXT,
    "order" INTEGER NOT NULL DEFAULT 100,

    CONSTRAINT "CatalogCategory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CatalogItem" (
    "id" TEXT NOT NULL,
    "categoryId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "shortDescription" TEXT NOT NULL,
    "description" TEXT,
    "icon" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "formSchema" JSONB NOT NULL DEFAULT '[]',
    "approvalPolicy" JSONB NOT NULL DEFAULT '{"steps":[]}',
    "fulfillmentTemplate" JSONB NOT NULL DEFAULT '{"tasks":[]}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CatalogItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RequestExt" (
    "taskId" TEXT NOT NULL,
    "requestedForId" TEXT NOT NULL,

    CONSTRAINT "RequestExt_pkey" PRIMARY KEY ("taskId")
);

-- CreateTable
CREATE TABLE "RequestItemExt" (
    "taskId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "catalogItemId" TEXT NOT NULL,
    "variables" JSONB NOT NULL DEFAULT '{}',
    "approvalState" TEXT NOT NULL DEFAULT 'not_required',

    CONSTRAINT "RequestItemExt_pkey" PRIMARY KEY ("taskId")
);

-- CreateTable
CREATE TABLE "FulfillmentExt" (
    "taskId" TEXT NOT NULL,
    "stage" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "FulfillmentExt_pkey" PRIMARY KEY ("taskId")
);

-- CreateTable
CREATE TABLE "Approval" (
    "id" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "step" INTEGER NOT NULL,
    "stepName" TEXT NOT NULL,
    "approverId" TEXT,
    "approverGroupId" TEXT,
    "state" TEXT NOT NULL DEFAULT 'requested',
    "comments" TEXT,
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Approval_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CatalogCategory_name_key" ON "CatalogCategory"("name");

-- CreateIndex
CREATE UNIQUE INDEX "CatalogItem_name_key" ON "CatalogItem"("name");

-- CreateIndex
CREATE INDEX "RequestItemExt_requestId_idx" ON "RequestItemExt"("requestId");

-- CreateIndex
CREATE INDEX "Approval_taskId_step_idx" ON "Approval"("taskId", "step");

-- CreateIndex
CREATE INDEX "Approval_approverId_state_idx" ON "Approval"("approverId", "state");

-- CreateIndex
CREATE INDEX "Approval_approverGroupId_state_idx" ON "Approval"("approverGroupId", "state");

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_managerId_fkey" FOREIGN KEY ("managerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CatalogItem" ADD CONSTRAINT "CatalogItem_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "CatalogCategory"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RequestExt" ADD CONSTRAINT "RequestExt_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RequestExt" ADD CONSTRAINT "RequestExt_requestedForId_fkey" FOREIGN KEY ("requestedForId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RequestItemExt" ADD CONSTRAINT "RequestItemExt_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RequestItemExt" ADD CONSTRAINT "RequestItemExt_catalogItemId_fkey" FOREIGN KEY ("catalogItemId") REFERENCES "CatalogItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FulfillmentExt" ADD CONSTRAINT "FulfillmentExt_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Approval" ADD CONSTRAINT "Approval_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Approval" ADD CONSTRAINT "Approval_approverId_fkey" FOREIGN KEY ("approverId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Approval" ADD CONSTRAINT "Approval_approverGroupId_fkey" FOREIGN KEY ("approverGroupId") REFERENCES "Group"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Approval" ADD CONSTRAINT "Approval_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
