import { BufferAttribute, DynamicDrawUsage, InstancedBufferAttribute, InstancedBufferGeometry, Mesh, type Material, type Object3D } from "three";

export type Layout = Readonly<Record<string, number>>;

// Why: 精灵、电缆和地面贴图都是每个实例一块四边形，按名字登记每实例的属性，容量不够时整块重建并释放旧的缓冲。
export class Quads<L extends Layout> {
    mesh: Mesh;
    count = 0;
    private capacity: number;
    private arrays: { [K in keyof L]: Float32Array };

    constructor(
        private readonly layout: L,
        material: Material,
        private readonly parent: Object3D,
        capacity: number,
    ) {
        this.capacity = capacity;
        const { mesh, arrays } = this.make(material, capacity);
        this.mesh = mesh;
        this.arrays = arrays;
        parent.add(mesh);
    }

    private make(material: Material, capacity: number): { mesh: Mesh; arrays: { [K in keyof L]: Float32Array } } {
        const geometry = new InstancedBufferGeometry();
        geometry.setAttribute("corner", new BufferAttribute(new Float32Array([-1, -1, 1, -1, 1, 1, -1, 1]), 2));
        geometry.setIndex([0, 1, 2, 0, 2, 3]);
        const arrays = {} as { [K in keyof L]: Float32Array };
        for (const [name, size] of Object.entries(this.layout)) {
            const array = new Float32Array(capacity * size);
            geometry.setAttribute(name, new InstancedBufferAttribute(array, size).setUsage(DynamicDrawUsage));
            arrays[name as keyof L] = array;
        }
        geometry.instanceCount = 0;
        const mesh = new Mesh(geometry, material);
        mesh.frustumCulled = false;
        mesh.visible = false;
        return { mesh, arrays };
    }

    reset(): void {
        this.count = 0;
    }

    slot(): number {
        if (this.count === this.capacity) {
            const old = this.mesh;
            const { mesh, arrays } = this.make(old.material as Material, this.capacity * 2);
            for (const name of Object.keys(this.layout) as (keyof L)[]) {
                arrays[name].set(this.arrays[name]);
            }
            mesh.renderOrder = old.renderOrder;
            this.parent.remove(old);
            old.geometry.dispose();
            this.parent.add(mesh);
            this.mesh = mesh;
            this.arrays = arrays;
            this.capacity *= 2;
        }
        this.count += 1;
        return this.count - 1;
    }

    put(name: keyof L, slot: number, x: number, y: number, z?: number, w?: number): void {
        const array = this.arrays[name];
        const offset = slot * this.layout[name]!;
        array[offset] = x;
        array[offset + 1] = y;
        if (z !== undefined) array[offset + 2] = z;
        if (w !== undefined) array[offset + 3] = w;
    }

    commit(): void {
        const geometry = this.mesh.geometry as InstancedBufferGeometry;
        geometry.instanceCount = this.count;
        this.mesh.visible = this.count > 0;
        if (this.count === 0) {
            return;
        }
        for (const [name, size] of Object.entries(this.layout)) {
            const attribute = geometry.getAttribute(name) as InstancedBufferAttribute;
            attribute.clearUpdateRanges();
            attribute.addUpdateRange(0, this.count * size);
            attribute.needsUpdate = true;
        }
    }

    dispose(): void {
        this.parent.remove(this.mesh);
        this.mesh.geometry.dispose();
        (this.mesh.material as Material).dispose();
    }
}
