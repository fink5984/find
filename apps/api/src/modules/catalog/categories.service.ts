import { Injectable } from "@nestjs/common";
import { type CategoryDto } from "@find/contracts";
import { PrismaService } from "../../database/prisma.service.js";
import { publicLotWhere } from "./visibility.js";

@Injectable()
export class CategoriesService {
  constructor(private readonly prisma: PrismaService) {}

  async list(): Promise<CategoryDto[]> {
    const rows = await this.prisma.client.category.findMany({
      orderBy: [{ sortOrder: "asc" }, { slug: "asc" }],
      select: {
        slug: true,
        nameHe: true,
        nameEn: true,
        // Counts only public lots — drafts never leak through aggregates.
        _count: { select: { lots: { where: publicLotWhere } } },
      },
    });
    return rows.map((r) => ({ slug: r.slug, name: { he: r.nameHe, en: r.nameEn }, lotCount: r._count.lots }));
  }
}
