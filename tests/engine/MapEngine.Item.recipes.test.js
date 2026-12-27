import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const hooks = vi.hoisted(() => new Map());
vi.mock('Network/NetworkManager.js', () => ({
	default: { hookPacket: (packet, handler) => hooks.set(packet, handler), sendPacket: vi.fn() }
}));
vi.mock('DB/DBManager.js', () => ({
	default: {
		INTERFACE_PATH: '',
		getMessage: () => '',
		getItemInfo: id => ({ identifiedResourceName: 'item', identifiedDisplayName: String(id) })
	}
}));
vi.mock('Core/Configs.js', () => ({ default: { get: (_key, fallback) => fallback } }));
vi.mock('Core/Client.js', () => ({ default: { loadFile: vi.fn(), loadFiles: vi.fn() } }));
vi.mock('Renderer/ItemObject.js', () => ({ default: {} }));
vi.mock('Renderer/Map/Altitude.js', () => ({ default: {} }));
vi.mock('Renderer/EffectManager.js', () => ({ default: {} }));
vi.mock('Renderer/Renderer.js', () => ({ default: { width: 1200, height: 800 } }));
vi.mock('Renderer/EntityManager.js', () => ({ default: {} }));
vi.mock('UI/CursorManager.js', () => ({ default: {} }));
vi.mock('UI/Scrollbar.js', () => ({ default: {} }));
vi.mock('UI/UIManager.js', () => ({ default: { addComponent: component => component } }));
vi.mock('UI/Elements/Elements.js', () => ({}));
vi.mock('UI/Components/ChatBox/ChatBox.js', () => ({ default: {} }));
vi.mock('UI/Components/ItemObtain/ItemObtain.js', () => ({ default: {} }));
vi.mock('UI/Components/ItemSelection/ItemSelection.js', () => ({ default: {} }));
vi.mock('UI/Components/Inventory/Inventory.js', () => ({ default: {} }));
vi.mock('UI/Components/CartItems/CartItems.js', () => ({ default: {} }));
vi.mock('UI/Components/Equipment/Equipment.js', () => ({ default: {} }));
vi.mock('UI/Components/PlayerViewEquip/PlayerViewEquip.js', () => ({ default: {} }));
vi.mock('UI/Components/SwitchEquip/SwitchEquip.js', () => ({ default: {} }));
vi.mock('UI/Components/MakeItemSelection/ItemListWindowSelection.js', () => ({ default: {} }));
vi.mock('UI/Components/Storage/Storage.js', () => ({ default: {} }));

import ItemEngine from 'Engine/MapEngine/Item.js';
import Network from 'Network/NetworkManager.js';
import PACKET from 'Network/PacketStructure.js';
import PACKETVER from 'Network/PacketVerManager.js';
import MakeItemSelection from 'UI/Components/MakeItemSelection/MakeItemSelection.js';
import BinaryReader from 'Utils/BinaryReader.js';

const originalVersion = PACKETVER.value;
ItemEngine();

function openRecipes(date, bytes) {
	PACKETVER.value = date;
	const reader = new BinaryReader(new Uint8Array(bytes));
	const list = new PACKET.ZC.MAKINGITEM_LIST(reader, bytes.length);
	expect(reader.tell()).toBe(bytes.length);
	hooks.get(PACKET.ZC.MAKINGITEM_LIST)(list);
	return MakeItemSelection.getRoot();
}

function confirm(root) {
	root.querySelector('ui-button.ok').click();
	expect(Network.sendPacket).toHaveBeenCalledTimes(1);
	const [packet] = Network.sendPacket.mock.calls[0];
	return [...new Uint8Array(packet.build().buffer)];
}

describe('Cooking and Special Pharmacy', () => {
	beforeEach(() => {
		MakeItemSelection.remove();
		Network.sendPacket.mockClear();
	});

	afterAll(() => {
		PACKETVER.value = originalVersion;
	});

	it.each([20181121, 20221005, 20250402])('can confirm the first recipe on %i without clicking it', date => {
		// Special Pharmacy (6), Concentrated Red Syrup Potion (1100003).
		const root = openRecipes(date, [6, 0, 0xe3, 0xc8, 0x10, 0]);
		expect(root.querySelector('.list .select')?.dataset.index).toBe('1100003');
		expect(confirm(root)).toEqual([0x5b, 0x02, 6, 0, 0xe3, 0xc8, 0x10, 0]);
	});

	it('keeps the high bytes of a manually selected recipe', () => {
		const root = openRecipes(20221005, [6, 0, 0x42, 0x18, 0, 0, 0xe3, 0xc8, 0x10, 0]);
		root.querySelector('.list .item:last-child').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
		expect(confirm(root)).toEqual([0x5b, 0x02, 6, 0, 0xe3, 0xc8, 0x10, 0]);
	});

	it('keeps a 16-bit recipe ID in the old six-byte reply', () => {
		const root = openRecipes(20181120, [4, 0, 0x8d, 0x30]);
		root.querySelector('.list .item').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
		expect(confirm(root)).toEqual([0x5b, 0x02, 4, 0, 0x8d, 0x30]);
	});
});
